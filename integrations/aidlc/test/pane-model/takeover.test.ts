process.env.TZ = 'UTC'
/**
 * Requests router w6 (notes/A03.md round 15): the component words now in copy.ts, the unit view's
 * model label, every unit of a module in the module view, the module lane's known names and the
 * agents table under the timeline.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UNIT_CHARS, UNIT_OF_CHAR } from '../../src/contract/index.js'
import type { AidlcSnapshot, PaneInput, SetupPlan } from '../../src/contract/index.js'
import { CAMP, CAMPAIGN, CHAT, FULL, LANE_TEXT, SHELL, TOAST, derive, moduleStateRows, moduleUnits } from '../../src/pane/model/index.js'
import type { ModuleLaneView, ModuleStateRows, PaneUi, PaneView, SelectionView } from '../../src/pane/model/index.js'
import { AT, generalSnapshot, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { treeFor } from './tree.js'

const NOW = Date.parse(AT)
const FULLUI = (w = 1440, h = 900): Partial<PaneUi> => ({ paneWidth: w, mapBox: { w: w - 656, h: h - 121 } })

function input(snap: AidlcSnapshot | null, opts: { full?: boolean } = {}): PaneInput {
  const p = paneInput(snap, opts.full ?? false)
  return { ...p, tree: snap ? treeFor(snap) : null }
}
const selOf = (v: PaneView): SelectionView => v.inspector.selection!
type ModSel = Extract<SelectionView, { kind: 'mod' }>
type UnitSel = Extract<SelectionView, { kind: 'unit' }>

/* ------------------------------------------------------------------ words */

test('copy.ts holds the component words with the same names and values', () => {
  assert.equal(TOAST.approvedFor('design', false), 'Design approved')
  assert.equal(TOAST.selected, 'Command selected. Press Ctrl+C, or Cmd+C on a Mac.')
  assert.equal(TOAST.notConfirmed, 'Not confirmed yet. Check the Now card before you try again.')
  const plan: SetupPlan = {
    v: 1, kind: 'init', workspace: 'w', profile: 'standard', mode: 'm', agent: 'generic', count: 3, notes: [],
    files: [{ path: 'aidlc/a.md', action: 'create' }, { path: 'aidlc/b.md', action: 'update' }, { path: 'docs/c.md', action: 'create' }, { path: 'docs/d.md', action: 'keep' }],
  }
  assert.equal(TOAST.preview(plan), 'aidlc/ 2 files, docs/ 1 file')
  assert.equal(TOAST.preview({ ...plan, files: [] }), '3 files')
  assert.equal(TOAST.kit('1.4.0', 'bundled'), 'Kit 1.4.0, bundled with Cortex')
  assert.equal(TOAST.kit(null, 'other'), 'Kit version unknown, not found')
  assert.equal(SHELL.rightLabel, 'Now, details and chat')
  assert.equal(LANE_TEXT.mode(true), 'hard')
  assert.equal(LANE_TEXT.findingsLabel('2 more findings', 'Implementation'), 'Show 2 more findings for Implementation')
  assert.equal(FULL.tests.line('T-12', FULL.tests.word.passed!), 'T-12, passed')
  assert.equal(FULL.filterLabel, 'Filter')
  assert.equal(CAMP.pillRetrying(1), '1 retrying')
  assert.equal(CAMP.cellsGroupedLabel('poly', 10), 'Units in poly, grouped by 10')
  assert.equal(CAMP.fuzz(60, 26658, 0), '60 s, 26,658 runs, 0 differences')
  assert.equal(CAMP.fuzz(60, null, null), '60 s')
  assert.equal(CAMP.unsafe(1, 1), '1 block, justified')
  assert.equal(CAMP.attempts(2, 2), '2, 2 repair rounds')
  assert.equal(CAMP.coverage(92), '92% of the source unit')
  assert.equal(CAMP.pending, '–')
  assert.equal(CAMP.indexTier('Parser (tree-sitter)'), 'Index: Parser (tree-sitter)')
  assert.equal(CHAT.review, 'Review')
  assert.equal(CHAT.commandElsewhere, 'Commands go in the main chat')
  assert.equal(CHAT.mainBusy, 'Finish the message in the main chat first')
  assert.equal(CHAT.answerElsewhere, 'Answer the question in the main chat')
  assert.equal(CHAT.noConversation, 'No conversation to send to yet')
})

/* ------------------------------------------------------------------ unit view model label */

test('unit view: the model label is the session label, or the unit agent own label as in the agent view', () => {
  const s = translationSnapshot()
  const idle = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'unit:0' }, NOW).view) as UnitSel
  assert.equal(idle.kind, 'unit')
  assert.equal(idle.agent, null)
  assert.equal(idle.model, 'DeepSeek V4.1 Flash', 'a unit nobody works on shows the session label (FINAL-DESIGN 5.8)')
  const worked = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'unit:93' }, NOW).view) as UnitSel
  const agent = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'agent:tr1' }, NOW).view)
  assert.ok(agent.kind === 'agent')
  assert.equal(worked.model, agent.model, 'the unit and agent details name the same model')
  const own: PaneInput = { ...paneInput(s, true), tree: treeFor(s, { tr1: { model: 'Local model' } }) }
  const ownSel = selOf(derive(own, { ...FULLUI(), sel: 'unit:93' }, NOW).view) as UnitSel
  assert.equal(ownSel.model, 'Local model', 'an agent with its own model label shows it')
})

/* ------------------------------------------------------------------ module view rows */

test('module view: every unit of the module in plan order, active ones with their agent, parked with its reason', () => {
  const s = translationSnapshot()
  const c = s.campaign!
  for (const m of c.modules) {
    const sel = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'mod:' + m.id }, NOW).view) as ModSel
    assert.equal(sel.kind, 'mod')
    assert.equal(sel.units.length, m.total, `${m.id}: one row per unit`)
    const u = moduleUnits(c).get(m.id)!
    sel.units.forEach((r, i) => {
      assert.equal(r.index, u.offset + i, `${m.id}: plan order`)
      assert.equal(r.module, m.id)
      const act = c.active.find(a => a.index === r.index)
      const park = c.parked.find(p => p.index === r.index)
      if (act) {
        assert.equal(r.key, act.id)
        assert.equal(r.state, act.step)
        assert.ok(r.agent, `${m.id}: an active unit names its agent`)
      } else if (park) {
        assert.equal(r.key, '#' + String(r.index))
        assert.equal(r.state, 'parked')
        assert.equal(r.name, park.name)
        assert.equal(r.id, park.id)
        assert.equal(r.sentence, park.reason)
      } else {
        assert.equal(r.key, '#' + String(r.index))
        assert.equal(r.state, UNIT_OF_CHAR[u.cells[i]!])
        assert.equal(r.name, CAMPAIGN.unnamed(m.id, r.index + 1))
        assert.equal(r.agent, null)
      }
    })
  }
  // "modlist:" opens the same view.
  const list = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'modlist:poly' }, NOW).view) as ModSel
  assert.equal(list.units.length, c.modules.find(m => m.id === 'poly')!.total)
})

test('module view: rows keep their objects when only time passes, and the active rows follow their agent', () => {
  const s = translationSnapshot()
  const ui = { ...FULLUI(), sel: 'mod:poly' }
  const a = derive(input(s, { full: true }), ui, NOW)
  const b = derive(input(structuredClone(s), { full: true }), ui, NOW + 400, a.memo)
  const sa = selOf(a.view) as ModSel, sb = selOf(b.view) as ModSel
  assert.equal(sb.units, sa.units, 'an equal update keeps the row list object')
  // A unit moves on: only its row changes.
  const s2 = structuredClone(s)
  const w = s2.campaign!.active.find(x => x.id === 'poly::winding_2')!
  w.step = 'equivalence'
  w.state_by_step = ['pass', 'pass', 'running', 'pending', 'pending']
  const cv = selOf(derive(input(s2, { full: true }), ui, NOW + 800, b.memo).view) as ModSel
  const at = cv.units.findIndex(r => r.key === 'poly::winding_2')
  assert.equal(cv.units[at]!.state, 'equivalence')
  cv.units.forEach((r, i) => { if (i !== at) assert.equal(r, sb.units[i], 'the other rows keep their objects') })
})

/** A copy of `s` where the first unit of `module` that no agent works on and is not parked has another state. */
function moveQueuedUnit(s: AidlcSnapshot, module: string, nth = 0): { snap: AidlcSnapshot; index: number } {
  const out = structuredClone(s)
  const c = out.campaign!
  const u = moduleUnits(c).get(module)!
  const busy = new Set([...c.active.map(a => a.index), ...c.parked.map(p => p.index)])
  const free = u.cells.split('').map((_, i) => u.offset + i).filter(i => !busy.has(i))
  const index = free[nth]!
  const was = UNIT_OF_CHAR[c.units![index]!]
  const ch = UNIT_CHARS[was === 'verified' ? 'queued' : 'verified']
  c.units = c.units!.slice(0, index) + ch + c.units!.slice(index + 1)
  return { snap: out, index }
}

test('module view: after a unit moves, the cached rows are the view rows, and the next equal update keeps them', () => {
  const s = translationSnapshot()
  const ui = { ...FULLUI(), sel: 'mod:poly' }
  const a = derive(input(s, { full: true }), ui, NOW)
  const { snap: s2, index } = moveQueuedUnit(s, 'poly')
  const b = derive(input(s2, { full: true }), ui, NOW + 400, a.memo)
  const sa = selOf(a.view) as ModSel, sb = selOf(b.view) as ModSel
  const at = sb.units.findIndex(r => r.index === index)
  assert.notEqual(sb.units[at], sa.units[at], "the moved unit's row is new")
  sb.units.forEach((r, i) => { if (i !== at) assert.equal(r, sa.units[i], 'every other row keeps its object') })
  const rowsOf = (memo: typeof a.memo) => (memo.parts.get('modrows:poly')!.value as ModuleStateRows).rows
  const check = (memo: typeof a.memo, view: PaneView, when: string) => {
    const units = (selOf(view) as ModSel).units
    const rows = rowsOf(memo)
    assert.equal(rows.length, units.length)
    let n = 0
    rows.forEach((r, i) => { if (r) { n++; assert.equal(r, units[i], `${when}: cached row ${String(i)} is the view row`) } })
    assert.ok(n > 0)
  }
  check(b.memo, b.view, 'after the change')
  // One more equal update (a new snapshot object with the same content, then a tick frame).
  const c = derive(input(structuredClone(s2), { full: true }), ui, NOW + 800, b.memo)
  assert.equal((selOf(c.view) as ModSel).units, sb.units, 'an equal update keeps the row list object')
  check(c.memo, c.view, 'after an equal update')
  const d = derive(input(structuredClone(s2), { full: true }), ui, NOW + 1800, c.memo)
  check(d.memo, d.view, 'after a tick')
  // A second move reuses the view rows: still only the moved row is new.
  const { snap: s3, index: index3 } = moveQueuedUnit(s2, 'poly', 1)
  const e = derive(input(s3, { full: true }), ui, NOW + 2200, d.memo)
  const se = selOf(e.view) as ModSel
  se.units.forEach((r, i) => {
    if (r.index === index3) assert.notEqual(r, sb.units[i])
    else assert.equal(r, sb.units[i], 'a second move keeps every other row')
  })
  check(e.memo, e.view, 'after a second move')
})

test('moduleStateRows: with the previous rows only a moved or re-parked unit gets a new row object', () => {
  const s = translationSnapshot()
  const c = s.campaign!
  const m = c.modules.find(x => x.id === 'poly')!
  const first = moduleStateRows(c, m, 'Rust')
  const { snap: s2, index } = moveQueuedUnit(s, 'poly')
  const c2 = s2.campaign!
  const m2 = c2.modules.find(x => x.id === 'poly')!
  const next = moduleStateRows(c2, m2, 'Rust', first)
  assert.deepEqual(next, moduleStateRows(c2, m2, 'Rust'), 'the same content as a fresh build')
  next.rows.forEach((r, i) => {
    if (!r) return
    if (next.indexes[i] === index) assert.notEqual(r, first.rows[i])
    else assert.equal(r, first.rows[i])
  })
  // A parked reason that changes makes that row again; another target makes every row again.
  const s3 = structuredClone(s2)
  s3.campaign!.parked.push({ id: 'poly::extra', index: index, name: 'poly::extra', module: 'poly', reason: 'Stack depth differs', bridge: null })
  const c3 = s3.campaign!
  const m3 = c3.modules.find(x => x.id === 'poly')!
  const parked = moduleStateRows(c3, m3, 'Rust', next)
  const pi = parked.indexes.indexOf(index)
  assert.equal(parked.rows[pi]!.state, 'parked')
  assert.equal(parked.rows[pi]!.sentence, 'Stack depth differs')
  c3.parked[c3.parked.length - 1] = { ...c3.parked[c3.parked.length - 1]!, reason: 'Heap layout differs' }
  const reworded = moduleStateRows(c3, m3, 'Rust', parked)
  assert.notEqual(reworded.rows[pi], parked.rows[pi])
  assert.equal(reworded.rows[pi]!.sentence, 'Heap layout differs')
  const other = moduleStateRows(c3, m3, 'Go', reworded)
  other.rows.forEach((r, i) => { if (r) assert.notEqual(r, reworded.rows[i]) })
})

test('module view: a grouped campaign still lists every unit of the module; counts only lists what has an index', () => {
  const s = translationSnapshot()
  const c = s.campaign!
  const scale = 10
  c.modules = c.modules.map(m => ({ ...m, total: m.total * scale, verified: m.verified * scale, parked: m.parked * scale, in_flight: m.in_flight * scale, counts: Object.fromEntries(Object.entries(m.counts).map(([k, n]) => [k, n! * scale])) }))
  c.unit_index = c.unit_index.map(r => ({ ...r, count: r.count * scale }))
  c.units = c.units!.split('').map(ch => ch.repeat(scale)).join('')
  for (const k of Object.keys(c.totals) as (keyof typeof c.totals)[]) c.totals[k] *= scale
  // Active and parked indexes follow the scaled string.
  c.active = c.active.map(u => ({ ...u, index: u.index * scale }))
  c.parked = c.parked.map(p => ({ ...p, index: p.index * scale }))
  const poly = c.modules.find(m => m.id === 'poly')!
  const g = selOf(derive(input(s, { full: true }), { ...FULLUI(), sel: 'modlist:poly' }, NOW).view) as ModSel
  assert.ok(g.detail.grouped)
  assert.equal(g.units.length, poly.total, 'above 600 units the module view still lists every unit')
  assert.equal(g.units.filter(r => r.agent).length, c.active.filter(u => u.module === 'poly').length)
  // Counts only (the unit string withheld): the units with a known index, in index order.
  const s2 = structuredClone(s)
  s2.campaign!.units = null
  const simplify = selOf(derive(input(s2, { full: true }), { ...FULLUI(), sel: 'mod:simplify' }, NOW).view) as ModSel
  assert.deepEqual(simplify.units.map(r => [r.index, r.state, r.name]), c.parked.filter(p => p.module === 'simplify').map(p => [p.index, 'parked', p.name]))
  const p2 = selOf(derive(input(s2, { full: true }), { ...FULLUI(), sel: 'mod:poly' }, NOW).view) as ModSel
  assert.deepEqual(p2.units.map(r => r.key), c.active.filter(u => u.module === 'poly').sort((x, y) => x.index - y.index).map(u => u.id))
})

/* ------------------------------------------------------------------ module lane names */

test('module lane: the detail carries the known names of the module, stable across equal updates', () => {
  const s = translationSnapshot()
  const c = s.campaign!
  // A parked unit in a module with agents at work, so its lane is in flight and named in the lane.
  c.parked.push({ id: 'poly::area_rec', index: 70, name: 'poly::area_rec', module: 'poly', reason: 'Stack depth differs', bridge: null })
  const lane = (v: PaneView, id: string) => v.lanes.find(l => l.key === 'm:' + id) as ModuleLaneView | undefined
  for (const id of ['poly', 'mesh']) {
    const v = derive(input(s), { open: 'm:' + id }, NOW).view
    const l = lane(v, id)
    assert.ok(l && l.detail, `${id}: lane expanded`)
    const want: Record<number, string> = {}
    for (const u of c.active) if (u.module === id) want[u.index] = u.name
    for (const p of c.parked) if (p.module === id) want[p.index] = p.name
    assert.deepEqual(l.detail.names, want)
    if (id === 'poly') assert.equal(l.detail.names[70], 'poly::area_rec', 'a parked unit is named in the lane')
  }
  const a = derive(input(s), { open: 'm:poly' }, NOW)
  const b = derive(input(structuredClone(s)), { open: 'm:poly' }, NOW + 400, a.memo)
  assert.equal(lane(b.view, 'poly')!.detail!.names, lane(a.view, 'poly')!.detail!.names, 'same object while the names do not change')
})

/* ------------------------------------------------------------------ agents table */

test('agents table: drawn whenever the full-screen layout is, under the timeline too', () => {
  const s = generalSnapshot()
  const map = derive(input(s, { full: true }), FULLUI(), NOW).view
  assert.ok(map.map)
  assert.equal(map.mapTable, map.map.table, 'the map carries the same table')
  assert.equal(map.mapTable!.rows.length, 3)
  const tl = derive(input(s, { full: true }), { ...FULLUI(), view: 'timeline' }, NOW).view
  assert.equal(tl.map, null)
  assert.ok(tl.timeline)
  assert.deepEqual(tl.mapTable, map.mapTable, 'the timeline view has the same table')
  assert.deepEqual(tl.mapTable!.head, ['Agent', 'Role', 'Task', 'Status', 'Doing', 'Started'])
  // Before the map box is measured the table is there already.
  const unmeasured = derive(input(s, { full: true }), { paneWidth: 1440 }, NOW).view
  assert.equal(unmeasured.map, null)
  assert.equal(unmeasured.mapTable!.rows.length, 3)
  // Docked and the narrow full screen (lanes layout) draw no table.
  assert.equal(derive(input(s), {}, NOW).view.mapTable, null)
  assert.equal(derive(input(s, { full: true }), { paneWidth: 500, mapBox: { w: 300, h: 400 } }, NOW).view.mapTable, null)
  assert.equal(derive(input(null, { full: true }), FULLUI(), NOW).view.mapTable, null, 'nothing while loading')
})
