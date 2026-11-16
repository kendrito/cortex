/**
 * The campaign view in the mockup's markup with prefixed names (A08d acceptance): the campaign block
 * docked and in the plan column (pair line, the one large figure, state bar and legend, wafer, evidence
 * tiles, the sentences before units and before approval, the not-verified line), the grouped wafer at
 * 1,800 and 2,400 units, the bench with stable slots and its "more in flight" link, parked reasons that
 * wrap, the unit, module and units-in-flight views, module stations, and the scripted translation
 * scenario. Static render: what the first paint draws (no effects). No banned words; only pane classes.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  BenchRegion, BenchRows, CampaignBlock, CampaignDetail, CampaignRegion, ModStationBody, ModuleDetail, PARKED_PLAN_INSET,
  PARKED_PLAN_SECTION, ParkedBody, ParkedRegion, parkedInsetStyles,
} from '../../src/pane/components/campaign/index.js'
import { LANE_SLOTS } from '../../src/pane/components/lanes/slots.js'
import type { MapNodeView, PaneView } from '../../src/pane/model/index.js'
import { BANNED, Provide, SESSION_MODEL, bigCampaign, bigInput, count, foreignClasses, recorder, sourceAt, stepWith, translationInput, viewOf } from './helpers.js'

const all: string[] = []
function html(node: ReactNode): string {
  const h = renderToStaticMarkup(<Provide cmds={recorder().cmds}>{node}</Provide>)
  all.push(h)
  return h
}
const camp = (v: PaneView, inPlan = false): string => html(<CampaignRegion view={v} inPlan={inPlan} />)
const between = (h: string, from: string, to: string): string => { const a = h.indexOf(from); const b = h.indexOf(to, a + from.length); return a < 0 ? '' : h.slice(a, b < 0 ? undefined : b) }

describe('campaign block (8.1)', () => {
  const { view } = viewOf(translationInput())
  const h = camp(view)
  it('is the Campaign region docked, with the pair line and the stage word', () => {
    assert.ok(h.startsWith('<div class="aidlc-camp" role="region" aria-label="Campaign"><h3 class="aidlc-sr" data-aidlc-id="camp-h3">Campaign</h3><div class="aidlc-pairl">'))
    assert.ok(h.includes('<div class="aidlc-pairl"><b>C++ to Rust</b><span>48.2k lines in 312 files, 214 units</span><span class="aidlc-stg">Translating</span></div>'))
  })
  it("draws the mockup pair line: pair name, one count item, the stage word (mockup campaignHTML .pairl)", () => {
    const line = between(h, '<div class="aidlc-pairl">', '</div>')
    assert.equal(count(line, '<span'), 2, 'one count item and the stage word')
    assert.equal(count(line, 'style='), 0, 'no inline style')
    assert.equal(line.replace(/<[^>]+>/gu, ''), 'C++ to Rust48.2k lines in 312 files, 214 unitsTranslating', 'the mockup words')
    assert.ok(h.includes('<span class="aidlc-stg">Translating</span>'))
  })
  it("has a visually hidden Campaign heading docked (FINAL-DESIGN 13 headings) and none in the plan column", () => {
    assert.equal(count(h, '<h3'), 1)
    assert.equal(count(camp(view, true), '<h3'), 0, 'the plan column titles the section itself')
  })
  it('has one large figure and the lines at its right', () => {
    assert.ok(h.includes('<div class="aidlc-big"><b>92 <small>of 214 units verified</small></b><span>21.4k of 48.2k lines</span></div>'))
    assert.equal(count(h, 'aidlc-big'), 1)
  })
  it("below 10,000 lines the total is the exact count, never 0.1k (live L6 v1: a 143-line campaign)", () => {
    const small = camp(viewOf(translationInput(c => { c.loc = { total: 143, verified: 0 } })).view)
    assert.ok(small.includes('<span>0 of 143 lines</span></div>'), 'exact count below 10,000')
    assert.ok(!small.includes('0.1k'))
    assert.ok(small.includes('<b>C++ to Rust</b><span>143 lines to translate in 312 files, 214 units</span><span class="aidlc-stg">'), 'the pair line agrees, labelled as the detection shows another count (N9): one count item')
    const edge = camp(viewOf(translationInput(c => { c.loc = { total: 999, verified: 999 } })).view)
    assert.ok(edge.includes('<span>999 of 999 lines</span></div>'))
    const from1k = camp(viewOf(translationInput(c => { c.loc = { total: 1_000, verified: 0 } })).view)
    assert.ok(from1k.includes('<span>0 of 1,000 lines</span></div>'), 'still exact below 10,000')
    const from10k = camp(viewOf(translationInput(c => { c.loc = { total: 10_000, verified: 0 } })).view)
    assert.ok(from10k.includes('<span>0 of 10.0k lines</span></div>'), 'from 10,000 the mockup form')
  })
  it('draws every state segment (zero ones without width) and a legend of the non-zero ones', () => {
    const bar = between(h, 'class="aidlc-segbar"', '</div>')
    assert.ok(bar.includes('role="img" aria-label="0 integrated, 92 verified, 6 in progress, 1 captured, 1 parked, 1 failed, 113 queued"'))
    assert.equal(count(bar, '<i class="aidlc-k-'), 7)
    assert.ok(bar.includes('<i class="aidlc-k-int" style="flex-grow:0"></i>'))
    assert.ok(bar.includes('<i class="aidlc-k-ver" style="flex-grow:92"></i>'))
    const legend = between(h, 'class="aidlc-legend"', '<div class="aidlc-wafer')
    assert.equal(count(legend, '<span>'), 6)
    assert.ok(legend.includes('<span><i class="aidlc-k-ver"></i>Verified <!-- -->92</span>') || legend.includes('<span><i class="aidlc-k-ver"></i>Verified 92</span>'))
  })
  it('has a wafer row per module with one button per unit and one tab stop', () => {
    const w = between(h, '<div class="aidlc-wafer aidlc-kd"', '<div class="aidlc-evid">')
    assert.ok(w.includes('role="group" aria-label="Units by module. Use arrow keys to move between units."'))
    assert.equal(count(w, '<div class="aidlc-wrow">'), 7)
    assert.equal(count(w, 'data-cell="'), 214)
    assert.equal(count(w, 'tabindex="0"'), 1)
    assert.ok(w.includes('<button type="button" class="aidlc-failed" data-open="unit:92" data-cell="92" tabindex="-1" aria-label="poly::clip_ring, mismatch, retrying"></button>'))
    assert.ok(w.includes('<span class="aidlc-wn">poly</span>'))
    assert.ok(w.includes('<span class="aidlc-wp">73<!-- -->%</span>') || w.includes('<span class="aidlc-wp">73%</span>'))
    assert.ok(!w.includes('aidlc-wscale'))
  })
  it('has the four evidence tiles after approval, the meter and the mismatch in bad', () => {
    const e = between(h, '<div class="aidlc-evid">', '<p ')
    assert.equal(count(e, 'class="aidlc-ev"'), 4)
    assert.ok(e.includes('<div class="aidlc-k">Equivalence</div>'))
    assert.ok(e.includes('<div class="aidlc-d aidlc-tone-bad">1 open mismatch</div>'))
    assert.ok(e.includes('<div class="aidlc-k">Clippy</div>'))
    // the meter is the worst unit against the per-unit limit: no segments while the block carries no `worst`
    assert.ok(!e.includes('aidlc-budget'), 'no meter size: no meter element')
    assert.ok(!e.includes('<small></small>'), 'an empty label draws no small tag')
    const worst = camp(viewOf(translationInput(c => { (c.unsafe as { worst?: number }).worst = 2 })).view)
    const meter = between(worst, '<div class="aidlc-budget">', '</div>')
    assert.equal(count(meter, '<i'), 8); assert.equal(count(meter, 'class="aidlc-on"'), 2)
  })
  it('shows the per-pair not-live-verified label when the adapter is not verified live (B.6, F.5 item 2)', () => {
    assert.ok(h.includes('<p class="aidlc-sent">C++ to Rust full loop not live-verified</p>'))
    const verified = camp(viewOf(translationInput(c => { c.live_verified = true })).view)
    assert.ok(!verified.includes('not live-verified'))
  })
  it('in the plan column it is not a region of its own', () => {
    const p = camp(view, true)
    assert.ok(p.startsWith('<div class="aidlc-camp">'))
  })
  it('marks the cell of an open unit view', () => {
    const s = camp(viewOf(translationInput(), { layer: 'unit:93' }).view)
    assert.ok(s.includes('class="aidlc-compiling aidlc-sel" data-open="unit:93"'))
    assert.equal(count(s, 'aidlc-sel'), 1)
  })
})

describe('campaign block before units and before approval (8.1 item 6, zero data 9.9)', () => {
  it('inventory: one sentence, no figure, no wafer, no zeros', () => {
    const h = camp(viewOf(translationInput(c => { c.stage = 'inventory'; c.modules = []; c.units = ''; c.unit_index = []; c.active = []; c.parked = [] })).view)
    assert.ok(h.includes('<span class="aidlc-stg">Inventory</span>'))
    assert.ok(h.includes('<p class="aidlc-sent">Reading 312 files read-only'))
    assert.ok(!h.includes('aidlc-big') && !h.includes('aidlc-wafer') && !h.includes('aidlc-segbar'))
    assert.ok(h.includes('<b>C++ to Rust</b><span>48.2k lines in 312 files</span><span class="aidlc-stg">'), 'no unit count before the plan')
  })
  it('design: the planner sentence', () => {
    const h = camp(viewOf(translationInput(c => { c.stage = 'design'; c.modules = []; c.units = ''; c.unit_index = []; c.active = []; c.parked = [] })).view)
    assert.ok(h.includes('<p class="aidlc-sent">The planner is cutting the code into units, leaves first.'))
  })
  it('the index tier in use (B.3) after the inventory or design sentence and while the plan waits for approval, never once approved', () => {
    const before = (stage: 'inventory' | 'design', tier: { tier: 1 | 2 | 3 | 4; label: string } | null) =>
      camp(viewOf(translationInput(c => { c.stage = stage; c.modules = []; c.units = ''; c.unit_index = []; c.active = []; c.parked = []; c.index_tier = tier; c.live_verified = true })).view)
    const inv = before('inventory', { tier: 2, label: 'Parser (tree-sitter)' })
    assert.ok(inv.includes('Units are planned after the inventory.</p><p class="aidlc-sent">Index: Parser (tree-sitter)</p></div>'))
    const des = before('design', { tier: 2, label: 'Parser (tree-sitter)' })
    assert.ok(des.includes('The count appears when the plan is written.</p><p class="aidlc-sent">Index: Parser (tree-sitter)</p></div>'))
    assert.ok(!before('inventory', null).includes('Index:'), 'no tier recorded: no line')
    for (const stage of ['running', 'integrating', 'done'] as const) {
      const h = camp(viewOf(translationInput(c => { c.stage = stage; c.index_tier = { tier: 2, label: 'Parser (tree-sitter)' } })).view)
      assert.ok(h.includes('aidlc-evid') && !h.includes('Index:'), `${stage}: approved, the mockup block, no tier line`)
    }
    // F.2 L5 "tier shown": the plan came straight after the inventory, the design is not approved yet.
    const design = (inPlan: boolean, tier: { tier: 1 | 2 | 3 | 4; label: string } | null) =>
      camp(viewOf(translationInput(c => { c.stage = 'design'; c.index_tier = tier; c.live_verified = true })).view, inPlan)
    const planned = design(false, { tier: 2, label: 'Parser (tree-sitter)' })
    assert.ok(planned.includes('aidlc-wafer'), 'the planned block')
    assert.ok(planned.includes('before it counts.</p><p class="aidlc-sent">Index: Parser (tree-sitter)</p></div>'), 'after the before-approval sentence, last in the block')
    assert.equal(count(planned, 'Index:'), 1)
    assert.ok(design(true, { tier: 2, label: 'Parser (tree-sitter)' }).includes('<p class="aidlc-sent">Index: Parser (tree-sitter)</p></div>'), 'the plan column too')
    assert.ok(!design(false, null).includes('Index:'), 'planned, no tier recorded: no line')
    const unverified = camp(viewOf(translationInput(c => { c.stage = 'design'; c.index_tier = { tier: 2, label: 'Parser (tree-sitter)' }; c.live_verified = false })).view)
    assert.ok(unverified.includes('<p class="aidlc-sent">Index: Parser (tree-sitter)</p><p class="aidlc-sent">C++ to Rust full loop not live-verified</p></div>'), 'the not-verified line stays last')
  })
  it('planned but not approved: the wafer, then one sentence instead of the tiles', () => {
    const h = camp(viewOf(translationInput(c => { c.stage = 'design' })).view)
    assert.ok(h.includes('aidlc-wafer'))
    assert.ok(!h.includes('aidlc-evid'))
    assert.ok(h.includes('<p class="aidlc-sent">Each unit is captured, translated, compiled, checked against the original and reviewed before it counts.</p>'))
  })
})

describe('grouped wafer (units=1800 and above the unit string)', () => {
  for (const [n, withString] of [[1800, true], [2400, false]] as const) {
    it(`${String(n)} units: a cell per group of 10, the row opens the unit list, a scale line`, () => {
      const c = bigCampaign(n, withString)
      const h = camp(viewOf(bigInput(n, withString)).view)
      const w = between(h, '<div class="aidlc-wafer aidlc-kd"', '<div class="aidlc-evid">')
      assert.ok(w.includes('role="group" aria-label="Units by module, grouped"'))
      assert.equal(count(w, '<button type="button" class="aidlc-wrow" data-open="modlist:'), 7)
      assert.ok(w.includes('data-open="modlist:poly" aria-label="Module poly: '))
      const groups = c.modules.reduce((s, m) => s + Math.ceil(m.total / 10), 0)
      assert.equal(count(w, '<i class="aidlc-'), groups)
      assert.equal(count(w, 'data-cell'), 0, 'no unit buttons')
      assert.ok(w.includes('<div class="aidlc-wscale">1 cell = 10 units, shown in the least advanced state of its group</div>'))
      assert.ok(h.includes(`of ${n.toLocaleString('en-US')} units verified`))
    })
  }
})

describe('on the bench (8.3)', () => {
  it('lists the units in flight under "On the bench" with the count', () => {
    const h = html(<BenchRegion view={viewOf(translationInput()).view} />)
    // heading and rows sit in one keyed element that exists only while the bench is shown: the block that grows in when it appears
    assert.ok(h.startsWith('<div data-aidlc-id="rs-bench" data-flip="rs-bench" data-ah=""><div data-flip="D:bench"><div class="aidlc-cl-head" role="heading" aria-level="3">'))
    assert.ok(h.endsWith('</button></div></div></div>'), 'the keyed element closes right before the block: nothing of the bench is outside it')
    assert.equal(count(h, 'data-flip="D:bench"'), 1)
    assert.ok(!/data-flip="D:bench"[^>]*style=/u.test(h), 'the keyed element has no padding or margin of its own (no pixel change at rest)')
    assert.ok(h.includes('<div class="aidlc-cl-head" role="heading" aria-level="3"><span><b>On the bench</b></span><span>3 in flight</span></div>'))
    assert.equal(count(h, '<button type="button" class="aidlc-urow"'), 3)
    assert.ok(h.includes('data-open="unit:92" data-flip="D:b:0" aria-label="poly::clip_ring, mismatch, retrying. Not equivalent: input 217, expected -0.0, got 0.0"'))
    assert.ok(h.includes('<span class="aidlc-u">poly::<wbr/>clip_<wbr/>ring</span>'), 'names wrap after :: and _')
    assert.ok(h.includes('<span class="aidlc-s aidlc-wrap aidlc-bad">Not equivalent: input 217, expected -0.0, got 0.0'))
    assert.equal(count(h, '<span class="aidlc-s aidlc-wrap'), 3, "every step sentence wraps, so a role name is never cut (parity round 6)")
    // a wrapped sentence changes the slot height: every docked slot is keyed so the motion engine glides it
    assert.equal(count(h, 'data-flip="D:b:'), 3)
    for (const i of [0, 1, 2]) assert.ok(h.includes(`data-open="unit:${String([92, 103, 93][i])}" data-flip="D:b:${String(i)}"`), `slot ${String(i)} carries its motion key`)
    assert.ok(h.includes('<span class="aidlc-lbs" aria-hidden="true"><span>CAP</span><span>COM</span><span>EQV</span><span>REV</span><span>INT</span></span>'))
  })
  it('keeps a freed slot as a blank row of the same height (stable slots)', () => {
    const first = viewOf(translationInput())
    const next = viewOf(translationInput(c => { c.active = c.active.filter(u => u.index !== 103) }), {}, first.memo)
    const a = html(<BenchRegion view={first.view} />)
    const b = html(<BenchRegion view={next.view} />)
    const order = (s: string): string[] => [...s.matchAll(/class="aidlc-urow"[^>]*?(?:data-open="(unit:\d+)"|aria-hidden="true")/gu)].map(m => m[1] ?? 'hole')
    assert.deepEqual(order(a), ['unit:92', 'unit:103', 'unit:93'])
    assert.deepEqual(order(b), ['unit:92', 'hole', 'unit:93'])
    assert.ok(b.includes('<div class="aidlc-urow" aria-hidden="true" style="visibility:hidden" data-flip="D:b:1"><span class="aidlc-u">unit</span>'))
    // the hole keeps the key of the row it replaced (a replacement for the engine, not a new row); the others keep theirs
    assert.ok(a.includes('data-open="unit:103" data-flip="D:b:1"'))
    const keys = (s: string): string[] => [...s.matchAll(/data-flip="(D:b:[^"]+)"/gu)].map(m => m[1]!)
    assert.deepEqual(keys(a), ['D:b:0', 'D:b:1', 'D:b:2'])
    assert.deepEqual(keys(b), keys(a))
  })
  it('ends with "+n more in flight" when more units are in flight than slots', () => {
    const h = html(<BenchRegion view={viewOf(bigInput(1800)).view} />)
    assert.ok(h.includes('<span>7 in flight</span>'))
    assert.equal(count(h, 'class="aidlc-urow"'), 5)
    // docked the link also carries its presence key: when it leaves it folds out where it was instead of going at once
    assert.ok(h.includes('<button type="button" class="aidlc-more-fl" data-open="inflight" data-flip="D:b:more" data-key="D:b:more">+2 more in flight</button>'))
    assert.ok(!h.includes('aidlc-folding') && !h.includes('tabindex'), 'at rest the link is an ordinary tab stop')
    assert.equal(count(h, 'data-flip="D:b:'), 6, 'five slots and the link')
  })
  it("carries the inspector's motion keys under either prop name: flip or prefix (A08c passes prefix=I:b)", () => {
    const bench = viewOf(bigInput(1800)).view.bench!
    const a = html(<BenchRows bench={bench} flip="I:b" />)
    const b = html(<BenchRows bench={bench} prefix="I:b" />)
    assert.equal(a, b)
    assert.equal(count(a, 'data-flip="I:b:'), 6)
    assert.ok(a.includes('data-flip="I:b:0"') && a.includes('data-flip="I:b:4"') && a.includes('data-flip="I:b:more"'))
    assert.ok(a.includes('<button type="button" class="aidlc-more-fl" data-open="inflight" data-flip="I:b:more">+2 more in flight</button>'), "the inspector's link is unchanged: no presence key")
    assert.ok(!a.includes('D:bench') && !a.includes('data-key'), 'the docked keys stay out of the inspector')
    assert.equal(count(html(<BenchRows bench={bench} />), 'data-flip'), 0, 'the bare rows carry no motion key')
  })
  it('is empty when nothing is in flight', () => {
    const h = html(<BenchRegion view={viewOf(translationInput(c => { c.active = [] })).view} />)
    assert.equal(h, '<div data-aidlc-id="rs-bench" data-flip="rs-bench" data-ah=""></div>')
  })
})

describe('parked (8.4)', () => {
  const parkedView = viewOf(translationInput()).view
  const h = html(<ParkedRegion view={parkedView} />)
  it('heads the list with the count and keys each row for motion', () => {
    assert.ok(h.includes('<div class="aidlc-cl-head" role="heading" aria-level="3"><span><b>Parked, bridged to the source build</b></span><span>1</span></div>'))
    assert.ok(h.includes('<button type="button" class="aidlc-urow" data-key="pk:168" data-flip="pk:168" data-open="unit:168" aria-label="' + parkedView.parked!.rows[0]!.name + ', parked. FFI stub. ' + parkedView.parked!.rows[0]!.reason + '">'))
  })
  it('shows the bridge and a reason that wraps and ends with what is needed, never an ellipsis', () => {
    assert.ok(h.includes('<span class="aidlc-ag">FFI stub</span>'))
    assert.ok(h.includes('<span class="aidlc-s aidlc-wrap">Recursion depth differs on 3 inputs. Needs a person or a stronger model.</span>'))
    assert.ok(!h.includes('…'))
  })
  it("docked keeps the mockup's 16 px inset: no heading style, rows padded 16 px", () => {
    assert.ok(h.includes('<div class="aidlc-cl-head" role="heading" aria-level="3"><span>'))
    assert.ok(h.includes('<div style="padding:0 16px"><button'))
    assert.deepEqual(parkedInsetStyles(16), { head: null, rows: { padding: '0 16px' } })
  })
  it('docked, heading and rows sit in one keyed element that grows in whole when the first unit is parked', () => {
    assert.ok(h.startsWith('<div data-aidlc-id="rs-park" data-flip="rs-park" data-ah=""><div data-flip="D:park"><div class="aidlc-cl-head" role="heading" aria-level="3">'))
    assert.ok(h.endsWith('</button></div></div></div>'))
    assert.equal(count(h, 'data-flip="D:park"'), 1)
    assert.ok(!/data-flip="D:park"[^>]*(style|class)=/u.test(h), 'the keyed element has no class and no style (no pixel change at rest)')
    const none = html(<ParkedRegion view={viewOf(translationInput(c => { c.parked = [] })).view} />)
    assert.equal(none, '<div data-aidlc-id="rs-park" data-flip="rs-park" data-ah=""></div>', 'nothing parked: the block is empty, with no keyed element')
    const body = html(<ParkedBody parked={viewOf(translationInput()).view.parked!} />)
    assert.ok(body.startsWith('<div class="aidlc-cl-head" role="heading" aria-level="3">') && !body.includes('D:park'), 'the plan column draws the body bare: its own section enters whole')
  })
  it("in the plan column the section bleeds only to the column padding, so it never overflows (live L8 v1)", () => {
    // .fs-left pads 14 px; the mockup bled 16 px and made r-left 2 px wider than its box (279 vs 277)
    assert.equal(PARKED_PLAN_INSET, 14)
    assert.deepEqual(PARKED_PLAN_SECTION, { margin: '0 -14px 18px' })
    assert.deepEqual(parkedInsetStyles(PARKED_PLAN_INSET), { head: { padding: '16px 22px 4px' }, rows: { padding: '0 14px' } })
    const v = viewOf(translationInput()).view
    const p = html(<section style={PARKED_PLAN_SECTION}><ParkedBody parked={v.parked!} inset={PARKED_PLAN_INSET} /></section>)
    assert.ok(p.startsWith('<section style="margin:0 -14px 18px">'))
    // rows at 14 - 14 + 14 = 14 px and the heading text at 22 px from the column edge: where the mockup draws them
    assert.ok(p.includes('<div class="aidlc-cl-head" role="heading" aria-level="3" style="padding:16px 22px 4px"><span><b>Parked, bridged to the source build</b></span><span>1</span></div>'))
    assert.ok(p.includes('<div style="padding:0 14px"><button type="button" class="aidlc-urow" data-key="pk:168"'))
    assert.ok(!p.includes('D:park'), 'the docked key stays out of the plan column')
    assert.ok(!p.includes('-16px'))
  })
})

describe('unit view (8.5), module view and units in flight', () => {
  const detail = (ui: Parameters<typeof viewOf>[1], full = false): string => {
    const { view } = viewOf(translationInput(undefined, full), ui)
    const sel = full ? view.inspector.selection : view.layer?.view
    assert.ok(sel)
    return html(<CampaignDetail view={view} selection={sel} inspector={full} />)
  }
  it('unit: module, name, state pill, track with labels, evidence level, nine facts, the finding', () => {
    const h = detail({ layer: 'unit:92' })
    assert.ok(h.startsWith('<div class="aidlc-dt-k">Unit in module poly</div><h3 class="aidlc-dt-title aidlc-code" style="font-size:14px;word-break:break-all">poly::clip_ring</h3>'))
    assert.ok(h.includes('<div class="aidlc-kv"><span class="aidlc-pill"><i class="aidlc-dot aidlc-bad"></i>Mismatch, retrying</span></div>'))
    assert.ok(h.includes('<span class="aidlc-ut aidlc-big aidlc-lab" role="img" aria-label="Captured: passed, Compiles: passed, Equivalent: failed, Reviewed: not yet, Integrated: not yet">'))
    assert.ok(h.includes('<div class="aidlc-h4" style="margin-top:4px">Evidence: not read yet</div>'), 'no level before the record: never inferred from the state')
    assert.equal(count(h, '<dt>'), 9)
    assert.ok(h.includes('<dt>Agent</dt><dd>'))
    assert.ok(h.includes(`<dt>Model</dt><dd><span class="aidlc-code">${SESSION_MODEL}</span></dd>`), 'the session model label in the code face (FINAL-DESIGN 5.8)')
    assert.ok(h.includes('<div class="aidlc-h4">Finding</div><div class="aidlc-gf" style="display:block">Not equivalent: input 217, expected -0.0, got 0.0</div>'))
  })
  it('a parked unit: no level before its record, the finding as a warning', () => {
    const h = detail({ layer: 'unit:168' })
    assert.ok(h.includes('Evidence: not read yet'))
    assert.ok(!h.includes('Evidence: parked'))
    assert.ok(h.includes('<div class="aidlc-gf aidlc-warn" style="display:block">Recursion depth differs on 3 inputs</div>'))
  })
  it('a unit no agent works on opens too (by index), with no finding', () => {
    const h = detail({ layer: 'unit:5' })
    assert.ok(h.includes('Unit in module geom'))
    assert.ok(h.includes('Evidence: not read yet'), 'a verified unit names no level before its record')
    assert.ok(!h.includes('differential'))
    assert.ok(!h.includes('Finding'))
  })
  it('the same view in the full-screen inspector', () => {
    const h = detail({ sel: 'unit:93' }, true)
    assert.ok(h.includes('poly::winding_2'))
  })
  it('module: counts as pills, then every unit of the module', () => {
    const h = detail({ layer: 'mod:poly' })
    assert.ok(h.startsWith('<div class="aidlc-dt-k">Module poly</div><h3 class="aidlc-dt-title aidlc-code" style="font-size:15px">poly</h3>'))
    assert.ok(h.includes('<span class="aidlc-pill"><i class="aidlc-dot aidlc-ok"></i>30 verified</span>'))
    assert.ok(h.includes('<span class="aidlc-pill"><i class="aidlc-dot aidlc-bad"></i>1 retrying</span>'))
    assert.ok(!h.includes('parked</span>'))
    assert.ok(h.includes('<div class="aidlc-h4">Units</div>'))
    assert.equal(count(h, 'class="aidlc-urow"'), 41)
  })
  it('module above 600 units: every unit of the module as a row, no grouped strip', () => {
    const { view } = viewOf(bigInput(1800), { layer: 'modlist:poly' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const h = html(<CampaignDetail view={view} selection={sel} inspector={false} />)
    assert.ok(!h.includes('grouped by 10'))
    assert.ok(!h.includes('role="img"'))
    assert.equal(count(h, 'class="aidlc-urow"'), sel.stats.total)
    assert.equal(sel.units.length, sel.stats.total)
    for (const u of sel.units) assert.ok(h.includes(`data-open="unit:${String(u.index)}"`), `unit ${String(u.index)} has its row`)
  })
  it('module with the unit string withheld (2,400 units, counts only): the grouped strip, then only the known units', () => {
    const { view } = viewOf(bigInput(2400), { layer: 'modlist:poly' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const h = html(<CampaignDetail view={view} selection={sel} inspector={false} />)
    assert.ok(h.includes('<div class="aidlc-cells" role="img" aria-label="Units in poly, grouped by 10" style="margin-bottom:6px">'))
    assert.ok(h.indexOf('grouped by 10') < h.indexOf('class="aidlc-urow"'), 'the strip leads the rows')
    assert.equal(count(h, 'class="aidlc-urow"'), 4, 'the four units in flight of poly')
    assert.equal(count(h, 'class="aidlc-urow"'), sel.units.length)
  })
  it('units in flight: the sentence and every active unit', () => {
    const h = detail({ layer: 'inflight' })
    assert.ok(h.startsWith('<h3 class="aidlc-dt-title">Units in flight</h3><div class="aidlc-muted" style="font-size:12.5px;margin-bottom:8px">3 of 214 units are between capture and review.</div><div style="margin:0 -10px">'))
    assert.equal(count(h, 'class="aidlc-urow"'), 3)
  })
  it('draws nothing for other selections', () => {
    const { view } = viewOf(translationInput(), { layer: 'log' })
    assert.equal(html(<CampaignDetail view={view} selection={view.layer!.view} inspector={false} />), '')
  })
})

describe('module stations (6.1, 8.2)', () => {
  const stats = { total: 41, verified: 30, active: 3, failed: 1, parked: 0, queued: 7 }
  it('the map node body: disc with ring and percent, id and the verified line', () => {
    const node: Extract<MapNodeView, { kind: 'mod' }> = { kind: 'mod', key: 's:poly', x: 0, y: 0, selected: false, aria: '', sel: 'mod:poly', id: 'poly', pct: 73, stats, line: '30 of 41 verified', lineTone: 'bad', parked: null }
    const h = html(<ModStationBody node={node} />)
    assert.ok(h.startsWith('<span class="aidlc-disc"><span class="aidlc-kd" style="position:absolute;inset:0"><svg width="48"'))
    assert.ok(h.includes('stroke="var(--aidlc-'), "the lanes' ring, in the pane's token names")
    assert.ok(!h.includes('stroke="var(--ok)"'))
    assert.ok(h.includes('<b>73<small>%</small></b>'))
    assert.ok(h.includes('<span class="aidlc-who aidlc-code" style="font-weight:600">poly</span><span class="aidlc-act" style="display:block"><span class="aidlc-tone-bad aidlc-stw">30 of 41 verified</span></span>'))
  })
  it('an expanded module lane: counts line, the module cells (a group with one tab stop), units at work', () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:poly' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const h = html(<ModuleDetail moduleId="poly" detail={sel.detail} names={view.campaign!.wafer!.names} />)
    assert.ok(h.startsWith('<div class="aidlc-fold-line">30 verified, '))
    assert.ok(h.includes('<div class="aidlc-cells" role="group" aria-label="Units in poly">'))
    assert.equal(count(h, 'tabindex="-1"'), 40)
    assert.equal(count(h, 'tabindex="0"'), 1, 'one tab stop')
    assert.match(h, new RegExp(`data-open="unit:${String(sel.detail.offset)}" aria-label="[^"]*" tabindex="0"`, 'u'), 'on the first cell')
    assert.equal(count(h, 'class="aidlc-urow"'), sel.detail.rows.length)
    assert.ok(!h.includes('Open the unit list'))
    const big = viewOf(bigInput(1800), { layer: 'mod:poly' }).view.layer!.view
    assert.ok(big.kind === 'mod')
    const g = html(<ModuleDetail moduleId="poly" detail={big.detail} />)
    assert.ok(g.includes('<div class="aidlc-cells" role="img" aria-label="Units in poly, grouped by 10">'))
    assert.ok(g.includes('<button type="button" class="aidlc-link" data-open="modlist:poly" style="font-size:12px;align-self:flex-start">Open the unit list</button>'))
  })
  it("without names the cell labels come from the detail's names, the others are <module> unit <n>", () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:poly' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const r = sel.detail.rows[0]!
    const h = html(<ModuleDetail moduleId="poly" detail={sel.detail} />)
    assert.ok(h.includes(`data-open="unit:${String(r.index)}" aria-label="${r.name}, `), 'a unit at work keeps its name')
    const other = sel.detail.offset + Array.from({ length: sel.detail.cells.length }, (_, i) => i).find(i => !sel.detail.rows.some(x => x.index === sel.detail.offset + i))!
    assert.ok(h.includes(`data-open="unit:${String(other)}" aria-label="poly unit ${String(other + 1)}, `))
    assert.equal(count(h, 'tabindex="-1"'), sel.detail.cells.length - 1)
    assert.equal(count(h, 'tabindex="0"'), 1)
  })
  it("names every known unit from the detail's names (A03 item 11): a parked unit of simplify mounted without names", () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:simplify' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const pk = view.campaign!.wafer!.names
    const row = view.parked!.rows.find(r => r.module === 'simplify')
    assert.ok(row, 'the fixture parks a unit of simplify')
    const parked = row.index
    assert.equal(pk[parked], row.name)
    assert.ok(!sel.detail.rows.some(r => r.index === parked), 'a parked unit is not a row of the lane')
    const bare = html(<ModuleDetail moduleId="simplify" detail={sel.detail} />)
    assert.ok(bare.includes(`data-open="unit:${String(parked)}" aria-label="${row.name}, `), 'its real name, as on the wafer')
    assert.ok(!bare.includes(`aria-label="simplify unit ${String(parked + 1)}, `))
    for (const [i, name] of Object.entries(pk)) {
      const index = Number(i)
      if (index < sel.detail.offset || index >= sel.detail.offset + sel.detail.cells.length) continue
      assert.ok(bare.includes(`data-open="unit:${i}" aria-label="${name}, `), `unit ${i} named like its wafer cell`)
    }
    const wins = html(<ModuleDetail moduleId="simplify" detail={{ ...sel.detail, names: {} }} names={pk} />)
    assert.ok(wins.includes(`data-open="unit:${String(parked)}" aria-label="${row.name}, `), 'passed names lead')
  })
  it('fills the lane slot the way Lane.tsx calls it: moduleId and detail, no names, a fragment in the .ldi', () => {
    const { view } = viewOf(translationInput(), { layer: 'mod:poly' })
    const sel = view.layer!.view
    assert.ok(sel.kind === 'mod')
    const before = LANE_SLOTS.ModuleDetail
    LANE_SLOTS.ModuleDetail = ModuleDetail
    try {
      const Slot = LANE_SLOTS.ModuleDetail
      const h = html(<div className="aidlc-ldi"><Slot moduleId="poly" detail={sel.detail} /></div>)
      assert.ok(h.startsWith('<div class="aidlc-ldi"><div class="aidlc-fold-line">'), 'no wrapper of its own')
      assert.ok(h.includes('<div class="aidlc-cells" role="group" aria-label="Units in poly">'))
      assert.equal(count(h, 'class="aidlc-urow"'), sel.detail.rows.length)
    } finally { LANE_SLOTS.ModuleDetail = before }
  })
})

describe('the scripted translation scenario', () => {
  const at = stepWith('translation', i => i.snapshot?.campaign?.stage === 'running' && (i.snapshot.campaign.active.length > 0), 80)
  it('renders the block, bench, parked and the views from the harness data', () => {
    assert.ok(at !== null, 'a running step')
    for (const full of [false, true]) {
      const s = sourceAt(`scn=translation&at=${String(at)}${full ? '&mode=full' : ''}`)
      try {
        const input = s.source.get()
        const { view } = viewOf(input, {})
        assert.ok(view.campaign, 'the campaign block')
        const h = camp(view, full)
        assert.ok(h.includes(`${view.counts.unitsVerified.toLocaleString('en-US')} <small>`), 'the figure agrees with the counts (11.11)')
        html(<BenchRegion view={view} />)
        html(<ParkedRegion view={view} />)
        const first = input.snapshot!.campaign!.active[0]!
        const { view: v2 } = viewOf(input, full ? { sel: `unit:${String(first.index)}` } : { layer: `unit:${String(first.index)}` })
        const sel = full ? v2.inspector.selection : v2.layer?.view
        assert.ok(sel && sel.kind === 'unit')
        assert.ok(html(<CampaignDetail view={v2} selection={sel} inspector={full} />).includes(first.name.split('::')[0]!))
      } finally { s.dispose() }
    }
  })
  it('a campaign block at the plan column step agrees with the block docked', () => {
    const s = sourceAt(`scn=translation&at=${String(at)}`)
    try {
      const { view } = viewOf(s.source.get())
      const a = renderToStaticMarkup(<Provide cmds={recorder().cmds}><CampaignBlock campaign={view.campaign!} inPlan selected={null} follow={null} /></Provide>)
      const b = renderToStaticMarkup(<Provide cmds={recorder().cmds}><CampaignBlock campaign={view.campaign!} inPlan={false} selected={null} follow={null} /></Provide>)
      const docked = ' role="region" aria-label="Campaign"><h3 class="aidlc-sr" data-aidlc-id="camp-h3">Campaign</h3>'
      assert.ok(b.includes(docked))
      assert.equal(a, b.replace(docked, '>'))
    } finally { s.dispose() }
  })
})

describe('words and classes', () => {
  it('has no banned words and only pane classes', () => {
    assert.ok(all.length > 20)
    for (const h of all) {
      assert.ok(!BANNED.test(h), 'banned word')
      assert.deepEqual(foreignClasses(h), [])
      assert.ok(!h.includes('…'), 'no ellipsis character in the markup')
    }
  })
})
