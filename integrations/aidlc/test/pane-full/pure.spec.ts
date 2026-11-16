/**
 * Pure parts of the full-screen layout: roving focus on the map (mockup moveFocus), the one tab stop,
 * the plan's overview prose, the remembered view, the right column's yield order of FINAL-DESIGN 3.2
 * (r2-r4), the breakpoints, the node classes, the timeline's long-run width, the plan column's scroll to a
 * selected group, the requirement view's lazy covering-test lines, and the presence keys that never revive
 * a folding row (A09 round 2 jump probe). (The unit view's facts are A08d's,
 * tested in test/pane-campaign.)
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fullLayoutKind, type MapNodeView } from '../../src/pane/model/index.js'
import { planRightColumn } from '../../src/pane/motion/fit.js'
import { HIDE_TIP_EVENT } from '../../src/pane/components/shell/Pane.js'
import {
  HIDE_TIP, barStop, drawerOf, freshKeys, movedBases, nearestScrollTop, nextBar, nextFocus, nodeClass, pulseLife, overviewText, parseView, placeKind, plainText, plotGridStyle, tabStop, testLines, viewKey, widthOf,
  type BarBox, type FocusBox, type FreshState,
} from '../../src/pane/components/full/index.js'

describe('roving focus on the map (mockup moveFocus)', () => {
  // orchestrator at the left middle, three stations on an arc, two agents in the seat column
  const orch: FocusBox = { key: 'orch', left: 100, top: 370, height: 58 }
  const nodes: FocusBox[] = [
    orch,
    { key: 's:41', left: 300, top: 150, height: 52 },
    { key: 's:42', left: 340, top: 374, height: 52 },
    { key: 's:43', left: 300, top: 600, height: 52 },
    { key: 'a:d1', left: 700, top: 160, height: 32 },
    { key: 'a:d2', left: 700, top: 390, height: 32 },
  ]
  it('Right from the orchestrator goes to the station in line with it, not the nearer one off the line', () => {
    assert.equal(nextFocus(orch, nodes, 'ArrowRight'), 's:42')
  })
  it('Down and Up move along the column, Left comes back, Home goes to the orchestrator', () => {
    const s42 = nodes[2]!
    assert.equal(nextFocus(s42, nodes, 'ArrowDown'), 's:43')
    assert.equal(nextFocus(s42, nodes, 'ArrowUp'), 's:41')
    assert.equal(nextFocus(s42, nodes, 'ArrowLeft'), 'orch')
    assert.equal(nextFocus(s42, nodes, 'ArrowRight'), 'a:d2')
    assert.equal(nextFocus(nodes[5]!, nodes, 'Home'), 'orch')
  })
  it('nothing more than 4 px ahead: no move', () => {
    assert.equal(nextFocus(orch, nodes, 'ArrowLeft'), null)
    assert.equal(nextFocus(nodes[4]!, [nodes[4]!, { key: 'x', left: 702, top: 160, height: 32 }], 'ArrowRight'), null)
  })
  it('sideways distance weighs 2.2 times the distance ahead', () => {
    const from: FocusBox = { key: 'f', left: 0, top: 0, height: 0 }
    // 100 ahead and 50 across (100 + 110) loses to 200 ahead in line (200)
    assert.equal(nextFocus(from, [{ key: 'off', left: 100, top: 50, height: 0 }, { key: 'line', left: 200, top: 0, height: 0 }], 'ArrowRight'), 'line')
  })
  it('the tab stop is the chosen node while it is on the map, else the orchestrator', () => {
    assert.equal(tabStop('s:41', new Set(['orch', 's:41'])), 's:41')
    assert.equal(tabStop('a:gone', new Set(['orch', 's:41'])), 'orch')
  })
})

describe("roving focus over the timeline bars (13, P6-10)", () => {
  // lane 0 the orchestrator (one bar for the whole run), lane 1 two occupants, lane 2 one bar, lane 4 one
  // bar (lane 3 has none, it folded away)
  const bars: BarBox[] = [
    { key: 'o', lane: 0, left: 0, width: 100 },
    { key: 'b2', lane: 1, left: 60, width: 30 },
    { key: 'b1', lane: 1, left: 5, width: 40 },
    { key: 'c1', lane: 2, left: 20, width: 10 },
    { key: 'e1', lane: 4, left: 80, width: 20 },
  ]
  it("Left and Right move along the lane in time order, whatever the input order", () => {
    assert.equal(nextBar('b1', bars, 'ArrowRight'), 'b2')
    assert.equal(nextBar('b2', bars, 'ArrowLeft'), 'b1')
    assert.equal(nextBar('b2', bars, 'ArrowRight'), null)
    assert.equal(nextBar('b1', bars, 'ArrowLeft'), null)
    assert.equal(nextBar('o', bars, 'ArrowRight'), null)
  })
  it("Home and End go to the first and last bar of the lane; none when already there", () => {
    assert.equal(nextBar('b2', bars, 'Home'), 'b1')
    assert.equal(nextBar('b1', bars, 'End'), 'b2')
    assert.equal(nextBar('b1', bars, 'Home'), null)
  })
  it("Up and Down go to the nearest lane with bars, to the bar closest in time; empty lanes are skipped", () => {
    // the orchestrator bar's middle is 50: b1 ends at 45 (5 away), b2 starts at 60 (10 away)
    assert.equal(nextBar('o', bars, 'ArrowDown'), 'b1')
    // b2 spans 60 to 90 (middle 75): the only bar on lane 2 is c1
    assert.equal(nextBar('b2', bars, 'ArrowDown'), 'c1')
    assert.equal(nextBar('c1', bars, 'ArrowDown'), 'e1', 'lane 3 has no bar: lane 4 is next')
    assert.equal(nextBar('e1', bars, 'ArrowUp'), 'c1')
    assert.equal(nextBar('c1', bars, 'ArrowUp'), 'b1', 'c1 (middle 25) lies inside b1')
    assert.equal(nextBar('b1', bars, 'ArrowUp'), 'o')
    assert.equal(nextBar('o', bars, 'ArrowUp'), null)
    assert.equal(nextBar('e1', bars, 'ArrowDown'), null)
  })
  it("a tie in time goes to the later bar", () => {
    const tie: BarBox[] = [{ key: 'm', lane: 0, left: 45, width: 10 }, { key: 'l', lane: 1, left: 30, width: 10 }, { key: 'r', lane: 1, left: 60, width: 10 }]
    assert.equal(nextBar('m', tie, 'ArrowDown'), 'r')
  })
  it("an unknown bar moves nowhere", () => {
    assert.equal(nextBar('gone', bars, 'ArrowDown'), null)
  })
  it("the tab stop is the chosen bar while it is drawn, else the latest orchestrator bar, else the first bar", () => {
    assert.equal(barStop('c1', bars), 'c1')
    assert.equal(barStop(null, bars), 'o')
    assert.equal(barStop('gone', bars), 'o')
    assert.equal(barStop(null, [{ key: 'o1', lane: 0, left: 0, width: 10 }, { key: 'o2', lane: 0, left: 50, width: 10 }]), 'o2')
    assert.equal(barStop(null, [{ key: 'x', lane: 2, left: 0, width: 10 }, { key: 'y', lane: 1, left: 0, width: 10 }]), 'x')
    assert.equal(barStop(null, []), null)
  })
})

describe('"Why this order" prose (5.9: plain text of the plan overview)', () => {
  it('takes the paragraphs under an overview heading, as plain text', () => {
    const md = '# Plan: export v2\n\nStatus: active\n\n## Overview\n\nThe **schema** comes first because the [writer](a.md) and the `audit log` both read it.\nThe backfill job runs beside it.\n\n- not prose\n\nThe rollout task waits for everything.\n\n## Milestones\n\n| a | b |\n'
    assert.equal(overviewText(md), 'The schema comes first because the writer and the audit log both read it. The backfill job runs beside it. The rollout task waits for everything.')
  })
  it('without an overview heading: the first prose paragraph after the title', () => {
    assert.equal(overviewText('# Title\n\n- a list\n\nFirst real paragraph\nwraps here.\n\nSecond one.\n'), 'First real paragraph wraps here.')
    assert.equal(overviewText('No heading at all.\n\nMore.'), 'No heading at all.')
  })
  it('code blocks are not prose; snake_case names keep their underscores', () => {
    assert.equal(overviewText('## Why\n\n```\ncode here\n```\n\nRuns export_schema_v2 first.\n'), 'Runs export_schema_v2 first.')
    assert.equal(plainText('a *b* and __c__ > d'), 'a b and c > d')
  })
  it('is never shortened', () => {
    const long = 'word '.repeat(600).trim()
    assert.equal(overviewText(`## Overview\n\n${long}\n`), long)
  })
})

describe('Map | Timeline is remembered per session (7)', () => {
  it('one key per session; only the two view names are read back', () => {
    assert.equal(viewKey('s1'), 'aidlc-view:s1')
    assert.notEqual(viewKey('s1'), viewKey('s2'))
    assert.equal(parseView('timeline'), 'timeline')
    assert.equal(parseView('map'), 'map')
    assert.equal(parseView('grid'), null)
    assert.equal(parseView(null), null)
  })
})

describe('the right column yields in the order of FINAL-DESIGN 3.2', () => {
  const base = { colH: 800, detH: 0, chatMin: false, chatForce: false, busy: false }
  it('with room: the chat takes clamp(200, 32 %, 300)', () => {
    const p = planRightColumn({ ...base, nowNat: 200, inspC: 300 })
    assert.equal(p.chatH, 256)
    assert.equal(p.squeezed, false); assert.equal(p.tight, false)
  })
  it('(1) a tall Now card: the chat gives up height first, keeping the inspector at 160', () => {
    const p = planRightColumn({ ...base, nowNat: 400, inspC: 300 })
    assert.equal(p.chatH, 800 - 400 - 160)
    assert.ok(p.chatH >= 200 && p.chatH < 256)
  })
  it('(2) the inspector shrinks to its own content when that is under 160 (two Recent rows do not reserve 160)', () => {
    const p = planRightColumn({ ...base, nowNat: 480, inspC: 110 })
    assert.equal(p.chatH, 800 - 480 - 110)
    assert.equal(p.squeezed, false)
  })
  it('(2) otherwise down to 96 px, the chat at 200', () => {
    const p = planRightColumn({ ...base, nowNat: 480, inspC: 300 })
    assert.equal(p.chatH, 200)
    assert.equal(p.tight, false)
  })
  it("(3) only then the chat falls to its 46 px bar, not stored as the person's choice", () => {
    const p = planRightColumn({ ...base, nowNat: 560, inspC: 300 })
    assert.equal(p.chatH, 46); assert.equal(p.squeezed, true)
  })
  it('(3) never while the composer has focus or a draft, nor after the person reopened it', () => {
    assert.equal(planRightColumn({ ...base, nowNat: 560, inspC: 300, busy: true }).chatH, 200)
    assert.equal(planRightColumn({ ...base, nowNat: 560, inspC: 300, chatForce: true }).chatH, 200)
  })
  it('(4) last, the Now card scrolls inside itself under a cap of at least 106 px', () => {
    const p = planRightColumn({ ...base, nowNat: 800, inspC: 300, busy: true })
    assert.equal(p.tight, true)
    assert.ok(p.cap !== null && p.cap >= 106)
  })
  it('round 2 case: a 10 px shortfall does not drop the chat to a bar above an empty inspector', () => {
    const p = planRightColumn({ ...base, colH: 816, nowNat: 360, inspC: 64 })
    assert.equal(p.squeezed, false)
    assert.ok(p.chatH >= 200)
  })
  it("the room came back: the person's reopen override is forgotten", () => {
    assert.equal(planRightColumn({ ...base, nowNat: 200, inspC: 300, chatForce: true }).clearForce, true)
  })
})

describe('breakpoints by pane width (3.2)', () => {
  it('1180 and up three columns, 860 to 1179 drawer, 560 to 859 stacked, under 560 the lane tree', () => {
    assert.equal(fullLayoutKind(1920), 'wide'); assert.equal(fullLayoutKind(1180), 'wide')
    assert.equal(fullLayoutKind(1179), 'drawer'); assert.equal(fullLayoutKind(860), 'drawer')
    assert.equal(fullLayoutKind(859), 'stacked'); assert.equal(fullLayoutKind(560), 'stacked')
    assert.equal(fullLayoutKind(559), 'narrow'); assert.equal(fullLayoutKind(390), 'narrow')
  })
  it('without the interface state, the width and the drawer are read from the view', () => {
    assert.equal(widthOf('wide'), 1180); assert.equal(widthOf('drawer'), 860); assert.equal(widthOf('stacked'), 560)
    assert.equal(drawerOf({ layout: 'drawer', header: { columnToggle: 'Hide the plan column' } } as never), true)
    assert.equal(drawerOf({ layout: 'drawer', header: { columnToggle: 'Show the plan column' } } as never), false)
    assert.equal(drawerOf({ layout: 'wide', header: { columnToggle: null } } as never), false)
  })
})

describe('map nodes', () => {
  const base = { x: 10, y: 20, selected: false, aria: '', sel: null }
  it('place kinds follow the mockup place()', () => {
    assert.equal(placeKind({ ...base, key: 'orch', kind: 'orch', status: 'running', activity: '', labelWidth: 180 }), 'orch')
    assert.equal(placeKind({ ...base, key: 'g:pending', kind: 'group', group: 'pending', n: 3, title: '', sub: '' }), 'group')
    assert.equal(placeKind({ ...base, key: 'chip:more', kind: 'chip', text: '+3 more working' }), 'chip')
  })
  it('classes: a leaving ghost fades fast, an arriving node hides its label, a selected pending station keeps both marks', () => {
    const ghost: MapNodeView = { ...base, key: 'ghost:1', kind: 'ghost', text: 'Tasks appear here once the plan is written.' }
    assert.equal(nodeClass(ghost, true, false), 'aidlc-mn aidlc-n-ghost aidlc-has-l aidlc-leave aidlc-fast')
    const st: MapNodeView = { ...base, key: 's:44', kind: 'task', id: 44, title: 't', ring: [], word: 'Up next', tone: 'idle', done: null, pending: true, selected: true, tip: { title: '', rows: [] } }
    assert.equal(nodeClass(st, false, true), 'aidlc-mn aidlc-sel aidlc-pending aidlc-n-st aidlc-arr')
  })
  it("the map hides its tooltip on the shell's Escape event", () => {
    assert.equal(HIDE_TIP, HIDE_TIP_EVENT)
  })
})

describe('handoff pulses keep nothing once they are gone (D.1)', () => {
  it("a pulse's cancel is dropped after travel, hold and fade (760 + 500 + 300 ms), or the held arc (1.2 s)", () => {
    assert.equal(pulseLife(false), 1560)
    assert.equal(pulseLife(true), 1200)
  })
})

describe('timeline longer than the 30 minute window', () => {
  it('fits the width up to 30 minutes; beyond, the plot is wider by the factor and scrolls', () => {
    assert.equal(plotGridStyle(1), undefined)
    assert.deepEqual(plotGridStyle(2), { width: 'calc(150px + (100% - 150px) * 2.0000)' })
  })
})

describe('lazy detail text', () => {
  it('covering tests (mockup: "TEST-014-01, passed", "Tagged test found, no result file", "No result yet")', () => {
    assert.deepEqual(testLines(null), ['No result yet'])
    assert.deepEqual(testLines({ tests: [] }), ['No result yet'])
    assert.deepEqual(testLines({ tests: [{ id: 'TEST-014-01', file: null, status: 'passed' }] }), ['TEST-014-01, passed'])
    assert.deepEqual(testLines({ tests: [{ id: 'TEST-015-01', file: null, status: 'static' }] }), ['Tagged test found, no result file'])
  })
})

describe('the plan column scrolls to a selected group (6.1)', () => {
  const box = { top: 100, bottom: 500 }
  it('a row already in full view does not scroll', () => {
    assert.equal(nearestScrollTop(box, { top: 100, bottom: 160 }, 40), null)
    assert.equal(nearestScrollTop(box, { top: 440, bottom: 500 }, 40), null)
  })
  it('a row below comes up just far enough to show its bottom edge', () => {
    assert.equal(nearestScrollTop(box, { top: 700, bottom: 760 }, 40), 40 + 260)
  })
  it('a row above comes down to the top edge; never above 0', () => {
    assert.equal(nearestScrollTop(box, { top: 20, bottom: 80 }, 300), 220)
    assert.equal(nearestScrollTop(box, { top: 20, bottom: 80 }, 30), 0)
  })
  it('a row taller than the box aligns its top', () => {
    assert.equal(nearestScrollTop(box, { top: 600, bottom: 1200 }, 0), 500)
  })
})

describe('keyed rows never revive a folding copy (mockup morph; A09 round 2 jump probe)', () => {
  const fresh = (): FreshState => ({ gen: new Map(), wanted: new Set() })
  it('first appearance and rows that stay keep their base key', () => {
    const st = fresh()
    assert.deepEqual(freshKeys(['I:h-tif', 'I:w-tif', 'I:h-recent'], st, new Set()), ['I:h-tif', 'I:w-tif', 'I:h-recent'])
    assert.deepEqual(freshKeys(['I:h-tif', 'I:w-tif', 'I:h-recent'], st, new Set(['I:h-tif', 'I:w-tif', 'I:h-recent'])), ['I:h-tif', 'I:w-tif', 'I:h-recent'])
  })
  it('a block wanted again while its old copy is still drawn (folding) is a new generation', () => {
    const st = fresh()
    freshKeys(['I:h-tif', 'I:w-tif', 'I:h-recent'], st, new Set())
    // the flight block leaves: it is drawn on, folding
    assert.deepEqual(freshKeys(['I:h-recent'], st, new Set(['I:h-tif', 'I:w-tif', 'I:h-recent'])), ['I:h-recent'])
    // it comes back while the old copy folds: a new element, the old one keeps folding
    const drawn = new Set(['I:h-tif', 'I:w-tif', 'I:h-recent'])
    assert.deepEqual(freshKeys(['I:h-tif', 'I:w-tif', 'I:h-recent'], st, drawn), ['I:h-tif~1', 'I:w-tif~1', 'I:h-recent'])
    // and keeps that key while it stays
    assert.deepEqual(freshKeys(['I:h-tif', 'I:w-tif', 'I:h-recent'], st, new Set(['I:h-tif', 'I:w-tif', 'I:h-tif~1', 'I:w-tif~1', 'I:h-recent'])), ['I:h-tif~1', 'I:w-tif~1', 'I:h-recent'])
  })
  it('a key that comes back after its old row is gone takes its base key again; nothing is remembered past the screen', () => {
    const st = fresh()
    freshKeys(['L:q:REQ-001', 'L:q:REQ-002'], st, new Set())
    freshKeys(['L:req-empty'], st, new Set(['L:q:REQ-001', 'L:q:REQ-002']))
    // both rows folded and were removed
    freshKeys(['L:req-empty'], st, new Set(['L:req-empty']))
    assert.deepEqual([...st.gen.keys()], ['L:req-empty'], 'the folded rows are forgotten')
    assert.deepEqual(freshKeys(['L:q:REQ-001'], st, new Set(['L:req-empty'])), ['L:q:REQ-001'])
  })
  it('two quick returns while two old copies fold take the first generation not drawn', () => {
    const st = fresh()
    freshKeys(['a'], st, new Set())
    freshKeys([], st, new Set(['a']))
    assert.deepEqual(freshKeys(['a'], st, new Set(['a'])), ['a~1'])
    freshKeys([], st, new Set(['a', 'a~1']))
    assert.deepEqual(freshKeys(['a'], st, new Set(['a', 'a~1'])), ['a~2'])
  })
  it('a second render with the same input (strict mode) keeps the keys', () => {
    const st = fresh()
    freshKeys(['a'], st, new Set())
    freshKeys([], st, new Set(['a']))
    const drawn = new Set(['a'])
    assert.deepEqual(freshKeys(['a'], st, drawn), ['a~1'])
    assert.deepEqual(freshKeys(['a'], st, new Set(['a', 'a~1'])), ['a~1'])
  })
  it('a kept row whose order changes is drawn new at its new place; the rows it passed keep their keys', () => {
    // A09 parity round 2: a re-stamped Recent line is re-sorted 4 rows up; React would move its row (96 px)
    // and the four it passed (24 px) in one frame
    const st = fresh()
    const was = ['I:e:g41i', 'I:e:g41d', 'I:e:t41', 'I:e:g42', 'I:e:g43']
    freshKeys(was, st, new Set())
    const now = ['I:e:g43', 'I:e:g41i', 'I:e:g41d', 'I:e:t41', 'I:e:g42']
    assert.deepEqual(freshKeys(now, st, new Set(was)), ['I:e:g43~1', 'I:e:g41i', 'I:e:g41d', 'I:e:t41', 'I:e:g42'])
    // the same input again (strict mode, or the next push) keeps the keys
    assert.deepEqual(freshKeys(now, st, new Set([...was, 'I:e:g43~1'])), ['I:e:g43~1', 'I:e:g41i', 'I:e:g41d', 'I:e:t41', 'I:e:g42'])
  })
  it('movedBases: only what leaves the longest run in old order; nothing when the order holds', () => {
    assert.deepEqual([...movedBases(['x', 'a', 'b', 'c'], new Set(['a', 'b', 'c']))], [], 'a new line on top moves nothing')
    assert.deepEqual([...movedBases(['a', 'c'], new Set(['a', 'b', 'c']))], [], 'a line that leaves moves nothing')
    assert.deepEqual([...movedBases(['d', 'a', 'b', 'c'], new Set(['a', 'b', 'c', 'd']))], ['d'])
    assert.deepEqual([...movedBases(['b', 'c', 'd', 'a'], new Set(['a', 'b', 'c', 'd']))], ['a'])
    assert.deepEqual([...movedBases(['a'], new Set())], [])
  })
})
