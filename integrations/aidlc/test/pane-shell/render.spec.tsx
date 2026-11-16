/**
 * The shell renders every Now card kind and every whole-pane state (A08a acceptance), from the scripted
 * scenarios the harness plays, in the mockup's markup with prefixed names (requests/A04.md item 2):
 * working, approval (with and without the approve route, note box, in flight), question, held, paused,
 * problem (kit and loading failed), done; loading, off, not set up, stale, kit problem, paused,
 * translation detection (detected, stop asked, why, stopped); docked, full screen, stacked and narrow;
 * reduced motion. No banned words; every class is a pane class.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NOW_KINDS, type NowKind } from '../../src/contract/index.js'
import { renderToStaticMarkup } from 'react-dom/server'
import { PlanTrack } from '../../src/pane/components/shell/PlanTrack.js'
import type { PaneUi, PipState, TrackPip, TrackView } from '../../src/pane/model/index.js'
import { DEMO_LINGER } from '../../src/pane/dev/index.js'
import { count, renderPane, sourceAt, stepWith } from './helpers.js'

const kinds = new Set<NowKind | 'loading'>()
const renders: string[] = []

function render(query: string, ui: Partial<PaneUi> = {}): string {
  const s = sourceAt(query)
  try {
    const html = renderPane(s.source, ui, s.source.params.noRoute)
    const m = /data-kind="([a-z]+)"/u.exec(html)
    if (m) kinds.add(m[1] as NowKind)
    if (/data-kind="working"/u.test(html) && html.includes('Reading the plan')) kinds.add('loading')
    renders.push(html)
    return html
  } finally { s.dispose() }
}

const approvalAt = stepWith('general', i => i.snapshot?.now?.kind === 'approval')
const workingAt = stepWith('general', i => i.snapshot?.now?.kind === 'working' && (i.snapshot.tasks?.length ?? 0) > 2)
const detectAt = stepWith('translation', i => !!i.snapshot?.detect && !i.snapshot.detect.stopped && i.snapshot.now?.kind !== 'approval')

describe('Now card kinds', () => {
  it('working: the phase word, no buttons, "Nothing needed from you."', () => {
    assert.ok(workingAt !== null)
    const h = render(`scn=general&at=${String(workingAt)}`)
    assert.match(h, /<section class="aidlc-nowc" data-aidlc-id="r-now" data-ah="" data-kind="working"/u)
    assert.match(h, /<div class="aidlc-nc-state"><i class="aidlc-dot aidlc-run"><\/i><span>[A-Z][a-z]+/u)
    assert.ok(h.includes('<div class="aidlc-nc-needs">Nothing needed from you.</div>'))
    assert.ok(!h.includes('aidlc-nc-acts'))
  })
  it('approval: Approve design, Request changes, Open the design, references wrapping at "/", fine print, needs line', () => {
    assert.ok(approvalAt !== null)
    const h = render(`scn=general&at=${String(approvalAt)}`)
    assert.ok(h.includes('data-kind="approval"'))
    assert.ok(h.includes('class="aidlc-btn aidlc-primary" data-act="approve"'))
    assert.ok(h.includes('class="aidlc-btn aidlc-ghost" data-act="changes"'))
    assert.ok(h.includes('class="aidlc-link" data-act="opendesign"'))
    assert.match(h, /<div class="aidlc-nc-refs"><button type="button" class="aidlc-link" data-act="openref" title="docs\/design\/hld\/export-pipeline.md"><span class="aidlc-seg">docs\/<\/span><wbr\/>/u)
    assert.ok(h.includes('Approving records a human review under your git identity. Agents cannot approve.'))
    assert.ok(h.includes('<b>Needed from you:</b> '))
  })
  it('approval without the approve route: the command and Copy instead of Approve', () => {
    const h = render(`scn=general&at=${String(approvalAt)}&noroute=1`)
    assert.ok(!h.includes('data-act="approve"'))
    assert.match(h, /<div class="aidlc-nc-copy"><code>aidlc review approve --gate design<\/code><button type="button" class="aidlc-btn aidlc-ghost" data-act="copycmd" aria-label="Copy the approval command">Copy<\/button><\/div>/u)
    assert.ok(h.includes('run the approval command, or ask for changes.'))
  })
  it('approval, request changes: the note box replaces the buttons', () => {
    const h = render(`scn=general&at=${String(approvalAt)}`, { noteOpen: true })
    assert.ok(h.includes('data-aidlc-id="nc-ta"'))
    assert.ok(h.includes('data-act="sendnote"') && h.includes('data-act="cancelnote"'))
    assert.ok(!h.includes('data-act="approve"'))
    assert.ok(h.includes('placeholder="What should change in the design?"'))
  })
  it('approval in flight: "Approving", and both buttons disabled', () => {
    const h = render(`scn=general&at=${String(approvalAt)}`, { inFlight: 'approve' })
    assert.match(h, /data-act="approve" disabled="">Approving</u)
    assert.match(h, /data-act="changes" disabled="">/u)
  })
  it('question: the title is never clamped; Answer in chat', () => {
    const h = render('scn=question')
    assert.ok(h.includes('data-kind="question"'))
    assert.ok(h.includes('data-act="answer"'))
  })
  it('held: Show what is missing', () => {
    const h = render('scn=held')
    assert.ok(h.includes('data-kind="held"'))
    assert.ok(h.includes('data-act="showmissing"'))
  })
  it('paused: Resume and Show the error; the pane is in its paused style', () => {
    const h = render('scn=paused')
    assert.ok(h.includes('data-kind="paused"'))
    assert.ok(h.includes('data-act="resume"') && h.includes('data-act="showerr"'))
    assert.ok(h.includes('class="aidlc-dk aidlc-is-paused"'))
    assert.ok(h.includes('<b>Needed from you:</b> resume the run when you are ready.'))
  })
  it('problem (kit): Retry the kit, Show kit path; kit-derived blocks desaturate, "as of" shown', () => {
    const h = render('scn=kit')
    assert.ok(h.includes('data-kind="problem"'))
    assert.ok(h.includes('data-act="retry"') && h.includes('data-act="kitinfo"'))
    assert.ok(h.includes('class="aidlc-dk aidlc-kitdown"'))
    assert.match(h, /data-aidlc-id="r-asof">Gate results as of \d\d:\d\d</u)
    assert.match(h, /class="aidlc-track aidlc-kd"/u)
  })
  it('done: four stats', () => {
    const h = render('scn=finished')
    assert.ok(h.includes('data-kind="done"'))
    assert.equal(count(h.slice(h.indexOf('aidlc-nc-stats')), '<div><b>'), 4)
  })
  it('every kind of the contract renders', () => {
    for (const k of NOW_KINDS) assert.ok(kinds.has(k), `kind ${k}`)
  })
})

describe('whole-pane states', () => {
  it('loading: "Reading the plan", the dimmed track, no facts bar content', () => {
    const h = render('scn=loading')
    assert.ok(h.includes('Reading the plan'))
    assert.match(h, /class="aidlc-track aidlc-dim aidlc-kd"/u)
    assert.ok(h.includes('<div class="aidlc-fbar" data-aidlc-id="r-fbar" hidden=""></div>'))
    assert.ok(!h.includes('aidlc-ffacts'))
  })
  it('loading failed: the plan could not be read, with Retry', () => {
    const h = render('scn=loading', { loadFailed: true })
    assert.ok(h.includes('data-kind="problem"'))
    assert.ok(h.includes('The plan could not be read'))
    assert.ok(h.includes('data-act="retryload"') && !h.includes('data-act="retry"'), 'the mockup retryload button')
  })
  it('off: the dimmed track, examples, /aidlc on and one text link, no primary button', () => {
    const h = render('scn=off')
    assert.ok(h.includes('<div class="aidlc-empty" data-window-drag-exclude=""><div class="aidlc-empty-in">'))
    assert.ok(h.includes('aria-label="Lifecycle phases, not started"'))
    assert.ok(h.includes('<h2>AIDLC is off for this session</h2>'))
    assert.ok(h.includes('<code>/aidlc on</code>') && h.includes('data-act="turnon"'))
    assert.ok(!h.includes('aidlc-primary'))
    assert.ok(!h.includes('aidlc-fbar'))
  })
  it('not set up: what will be written, Set up AIDLC, Preview the files, how to remove it', () => {
    const h = render('scn=notinit')
    assert.match(h, /<h2>Set up AIDLC in [\w-]+<\/h2>/u)
    assert.ok(h.includes('<code>aidlc/</code>') && h.includes('<code>docs/</code>') && h.includes('<code>/aidlc off</code>'))
    assert.ok(h.includes('class="aidlc-btn aidlc-primary" data-act="setup"') && h.includes('data-act="preview"'))
    assert.equal(count(h, 'aidlc-primary'), 1, 'one primary button (Set up AIDLC); the unopened settings layer draws no Save')
    assert.ok(h.includes('class="aidlc-glyph"'))
  })
  it('stale: "out of date" in the facts bar and footer, the header at full ink as the mockup draws it', () => {
    const h = render('scn=stale')
    assert.ok(h.includes('out of date'))
    assert.ok(h.includes('<div class="aidlc-tt"><h2 class="aidlc-title"'))
    assert.ok(!h.includes('hd-dim'))
    assert.ok(h.includes('aidlc-dot aidlc-wait'))
  })
  it('the facts footer ends the docked scroll and the facts bar is pinned below it', () => {
    const h = render(`scn=general&at=${String(workingAt)}`)
    const scroll = h.indexOf('data-aidlc-id="r-scroll"'), facts = h.indexOf('aidlc-ffacts'), bar = h.indexOf('data-aidlc-id="r-fbar"')
    assert.ok(scroll >= 0 && facts > scroll && bar > facts)
    assert.ok(h.includes('data-open="log"'))
  })
})

describe('detection strip', () => {
  it('detected: the sentence, Stop campaign and Why; never truncated', () => {
    assert.ok(detectAt !== null)
    const h = render(`scn=translation&at=${String(detectAt)}`)
    assert.match(h, /<div class="aidlc-detw" tabindex="-1"><div class="aidlc-detect" role="status">/u)
    assert.ok(h.includes('<b>Translation campaign detected:</b>'))
    assert.ok(h.includes('data-act="stopask"') && h.includes('data-act="why"'))
  })
  it('stop asked once; why opens the signals', () => {
    const ask = render(`scn=translation&at=${String(detectAt)}`, { stopAsk: true })
    assert.ok(ask.includes('Run this as an ordinary task instead? Evidence so far is kept.'))
    assert.ok(ask.includes('data-act="stopyes"') && ask.includes('data-act="stopno"'))
    const why = render(`scn=translation&at=${String(detectAt)}`, { whyOpen: true })
    assert.match(why, /<div class="aidlc-pop" id="[^"]+" data-aidlc-id="whypop" role="dialog" aria-label="Why this was detected"><b class="aidlc-pt">Why this looks like a translation<\/b><ul><li>/u)
    assert.ok(why.includes('aria-expanded="true"'))
  })
})

describe('layouts', () => {
  it('full screen at 1440: header band with track and stats, three columns, the Now card on the right', () => {
    const h = render(`scn=general&at=${String(workingAt)}&mode=full`, { paneWidth: 1440 })
    assert.ok(h.includes('<div class="aidlc-fs">'))
    assert.ok(h.includes('class="aidlc-fs-top"'))
    assert.match(h, /class="aidlc-track aidlc-wide aidlc-kd"/u)
    assert.ok(h.includes('tabindex="-1"'))
    assert.ok(h.includes('class="aidlc-stat"') && h.includes('class="aidlc-stat aidlc-tok"'))
    assert.ok(h.includes('class="aidlc-btn aidlc-ghost aidlc-drawer-btn" data-act="drawer"'))
    const right = h.indexOf('data-aidlc-id="r-right"')
    assert.ok(right > 0 && h.indexOf('data-aidlc-id="r-now"') > right && h.indexOf('data-aidlc-id="r-chat"') > right)
    assert.ok(h.includes('data-ah="flex"'))
  })
  it('full screen under 560 px: the docked column with the chat as a 46 px bar', () => {
    const h = render(`scn=general&at=${String(workingAt)}&mode=full`, { paneWidth: 390 })
    assert.ok(h.includes('class="aidlc-dk aidlc-withbar"'))
    assert.ok(h.includes('class="aidlc-mchat aidlc-sheet aidlc-min"'))
  })
  it('full screen loading: one centred column', () => {
    const h = render('scn=loading&mode=full', { paneWidth: 1440 })
    assert.ok(h.includes('<div class="aidlc-empty aidlc-fs-load" data-window-drag-exclude=""><div class="aidlc-empty-in">'))
  })
  it('reduced motion is carried to the root', () => {
    const h = render(`scn=general&at=${String(workingAt)}&rm=1`)
    assert.match(h, /<div class="aidlc-root" data-reduced=""/u)
  })
  it('the plan track marks the current phase for screen readers', () => {
    const h = render(`scn=general&at=${String(workingAt)}`)
    assert.equal(count(h, 'aria-current="step"'), 1)
    assert.match(h, /<li class="aidlc-ph aidlc-[a-z]+[^"]* aidlc-now[^"]*" aria-current="step"/u)
  })
})

describe('linger windows from the harness (dev.linger, requests/A04.md item 10)', () => {
  it('general-27 with the harness windows: the finished Python developer and Test author still linger as rows', () => {
    const s = sourceAt('scn=general&at=27&speed=0.5')
    try {
      s.timers.advance(1300)
      const h = renderPane(s.source, { paneWidth: 420 }, false, DEMO_LINGER)
      renders.push(h)
      assert.ok(h.includes('12 passed in 3.1s'), 'Python developer row on Task 41')
      assert.ok(h.includes('2 parity tests written'), 'Test author row on Task 42')
    } finally { s.dispose() }
  })
})

describe('replay of the fast-forwarded steps (dev.replay, requests/A04.md item 14)', () => {
  it("general-27 full screen: the first paint keeps the activity line only a skipped step proves", () => {
    const s = sourceAt('scn=general&at=27&speed=0.5&mode=full')
    try {
      s.timers.advance(1300)
      assert.ok(s.source.replay().frames.length > 0, 'the at= boot fast-forwarded steps')
      const h = renderPane(s.source, { paneWidth: 1440 }, false, DEMO_LINGER, true)
      renders.push(h)
      assert.ok(h.includes('Task 41: checking Validation'), 'the Task 41 validation check from the replay')
    } finally { s.dispose() }
  })
  it("translation-30: the bench slots of the first paint are picked fresh, as the mockup boot render picks them", () => {
    const s = sourceAt('scn=translation&at=30&speed=0.5')
    try {
      s.timers.advance(1300)
      assert.ok(s.source.replay().frames.length > 0, 'the at= boot fast-forwarded steps')
      const h = renderPane(s.source, { paneWidth: 420 }, false, DEMO_LINGER, true)
      renders.push(h)
      const at = h.indexOf('On the bench')
      assert.ok(at >= 0, 'the bench is drawn')
      const end = h.indexOf('aidlc-more-fl', at)
      const block = h.slice(at, end > at ? end : at + 6000)
      // mockup (benchUnits on its first render after fastForward): hull_4, face_normals, winding_4, weld_2, area_5
      const order = ['hull_4', 'face_normals', 'winding_4', 'weld_2', 'area_5'].map(n => block.indexOf(n))
      assert.ok(order.every(i => i >= 0), `every mockup slot is on the bench: ${order.join(',')}`)
      for (let i = 1; i < order.length; i++) assert.ok(order[i - 1]! < order[i]!, `slot ${String(i)} follows slot ${String(i - 1)}`)
      if (end > at) assert.ok(!block.includes('contains_point_4'), 'no slot carried from a skipped step')
    } finally { s.dispose() }
  })
})

// last: the suites above run first (node:test runs a file's tests in order) and fill `renders`
describe('every render', () => {
  it('has no banned words and only pane classes', () => {
    assert.ok(renders.length > 20)
    for (const h of renders) {
      assert.ok(!/\b(Claude|Anthropic|OpenAI|ChatGPT|Gemini|DeepSeek|Copilot)\b/u.test(h), 'banned word')
      for (const m of h.matchAll(/class="([^"]*)"/gu)) for (const c of m[1]!.split(' ')) assert.ok(c.startsWith('aidlc-'), `class "${c}"`)
    }
  })
})

describe('plan track unknown mark (requests/A03.md item 24)', () => {
  const pip = (key: string, state: PipState, extra: Partial<TrackPip> = {}): TrackPip => ({
    key, name: key, full: key, gateId: `G-${key}`, human: false, state, isNow: false, connector: false, unknown: false,
    aria: `${key}: ${state}`, title: key, label: `G-${key}`, ...extra,
  })
  const track = (pips: TrackPip[]): TrackView => ({ pips, dim: false, wide: false, current: 2 })
  const liClasses = (h: string): string[] => [...h.matchAll(/<li class="([^"]*)"/gu)].map(m => m[1]!)

  it('a no-result gate phase behind the current one carries the unknown class; its connector stays pending', () => {
    const view = track([pip('a', 'pass'), pip('b', 'pending', { unknown: true, aria: 'b: no result' }), pip('c', 'cur', { isNow: true })])
    for (const full of [false, true]) {
      const cls = liClasses(renderToStaticMarkup(<PlanTrack track={view} full={full} />))
      assert.equal(cls.length, 3)
      assert.ok(cls[1]!.split(' ').includes('aidlc-unknown'), `unknown pip class (${full ? 'full' : 'docked'}): ${cls[1]!}`)
      assert.ok(cls[1]!.split(' ').includes('aidlc-pending'), 'its state stays pending')
      assert.ok(!cls[1]!.split(' ').includes('aidlc-c-ok'), 'pending connector into it')
      assert.ok(!cls[2]!.split(' ').includes('aidlc-c-ok'), 'pending connector out of it')
      for (const i of [0, 2]) assert.ok(!cls[i]!.split(' ').includes('aidlc-unknown'), `pip ${String(i)} is not unknown`)
    }
  })
  it('a not-started pip and the state screen track never draw the unknown mark', () => {
    const view = track([pip('a', 'pending'), pip('b', 'pending', { unknown: true })])
    const off = renderToStaticMarkup(<PlanTrack track={view} full={false} label="Lifecycle phases, not started" />)
    assert.ok(!off.includes('aidlc-unknown'), 'state screen: every pip hollow')
    const on = liClasses(renderToStaticMarkup(<PlanTrack track={track([pip('a', 'pending')])} full={false} />))
    assert.ok(!on[0]!.includes('aidlc-unknown'), 'not started is the plain pending pip')
  })
})
