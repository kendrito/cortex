/**
 * The full-screen layout in a DOM (jsdom): the breakpoints (three columns, the plan-column drawer, the
 * stacked layout, the lane tree under 560 px), the plan column (plan, milestones, requirements, health;
 * the empty sentence before the plan exists; a selected group station scrolls it to that group), the
 * inspector's default view and the swap to a selection and back, and the layers content for every
 * selection kind, with the lazy covering tests and unit evidence fetched through the pane's actions
 * (the campaign's views are A08d's, composed here), a block that comes back while it folds is drawn new
 * (A09 round 2 jump probe), a leaving row draws from its captured item (A09 parity round 2), and a Recent
 * line the model re-sorts grows in at its new place while its old copy folds (A09 parity round 2, r-right);
 * keyboard focus survives the inspector swap (R3-1), a folding control has no tab stop (R3-2), and the
 * parked section bleeds only to the column padding (live L8, L11).
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, useLayoutEffect } from 'react'
import type { PaneActions } from '../../src/contract/index.js'
import { DEFAULT_UI, derive, type LogEntry, type PaneView, type PlanRowView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionColumn, MotionContext } from '../../src/pane/motion/react.js'
import { Inspector, KeyedHistory } from '../../src/pane/components/full/Inspector.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { BOXES, frameAt, liveAt, withFull, type Frame } from './host.js'

after(() => { env.cleanup() })

const WIDE = { paneWidth: 1440, mapBox: BOXES[1]!.box }

/** The first step of a scenario whose input passes `pred` (null when none up to `max`). */
function stepWhere(scn: 'general' | 'translation', pred: (f: Frame) => boolean, from = 1, max = 80): number | null {
  for (let at = from; at <= max; at++) if (pred(frameAt(`scn=${scn}&at=${String(at)}&mode=full`))) return at
  return null
}

const planAt = stepWhere('general', f => (f.input.snapshot?.tasks?.length ?? 0) >= 3 && (f.input.snapshot?.requirements?.length ?? 0) > 0) ?? 24
const runningCampaign = stepWhere('translation', f => { const c = f.input.snapshot?.campaign; return c?.stage === 'running' && c.active.length > 0 })

describe('breakpoints (3.2)', () => {
  it('1180 and up: three columns, no drawer', async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1920, mapBox: BOXES[0]!.box }, async m => {
      assert.equal(m.q('.aidlc-root').dataset.layout, 'wide')
      for (const id of ['r-left', 'r-mapwrap', 'r-right', 'r-insp', 'r-map', 'r-tl', 'r-maptable']) assert.ok(m.q(`[data-aidlc-id="${id}"]`))
      assert.ok(!m.q('[data-aidlc-id="r-main"]').classList.contains('aidlc-drawer'))
    })
  })
  it('860 to 1179: the plan column is a drawer the header toggle opens and closes', async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1100, mapBox: BOXES[2]!.box }, async m => {
      assert.equal(m.q('.aidlc-root').dataset.layout, 'drawer')
      const btn = m.q('[data-act="drawer"]')
      assert.equal(btn.getAttribute('aria-expanded'), 'false')
      assert.equal(btn.getAttribute('aria-label'), 'Show the plan column')
      await m.click(btn)
      assert.equal(m.ui().drawer, true)
      assert.ok(m.q('[data-aidlc-id="r-main"]').classList.contains('aidlc-drawer'))
      assert.equal(m.q('[data-act="drawer"]').getAttribute('aria-label'), 'Hide the plan column')
      await m.click('[data-act="drawer"]')
      assert.ok(!m.q('[data-aidlc-id="r-main"]').classList.contains('aidlc-drawer'))
    })
  })
  it('560 to 859: stacked (the map is drawn, the Now card first in the right column)', async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 768, mapBox: BOXES[3]!.box }, async m => {
      assert.equal(m.q('.aidlc-root').dataset.layout, 'stacked')
      assert.ok(m.view().map, 'the map is drawn at 768')
      const right = m.q('[data-aidlc-id="r-right"]')
      assert.ok(right.children[1]!.classList.contains('aidlc-fs-now'), 'the Now card comes right after the detection block')
    })
  })
  it('under 560: the lane tree, not the map (the Pane draws the docked layout)', async () => {
    await withFull(frameAt('scn=general&at=24&mode=full', 390), { paneWidth: 390, mapBox: null }, async m => {
      assert.equal(m.view().layout, 'narrow')
      assert.equal(m.view().lanesLayout, true)
      assert.equal(m.host.querySelector('[data-aidlc-id="r-map"]'), null)
    })
  })
})

describe('the plan column (5.9)', () => {
  it('plan, milestones and task rows, requirements, health, in that order', async () => {
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), WIDE, async m => {
      const plan = m.view().plan
      const left = m.q('[data-aidlc-id="r-left"]')
      const sections = Array.from(left.querySelectorAll('section')).map(s => s.dataset.flip)
      assert.deepEqual(sections, ['L:plan', 'L:req', 'L:health'])
      assert.equal(left.querySelectorAll('.aidlc-ms-h').length, plan.groups.length)
      const rows = left.querySelectorAll<HTMLElement>('.aidlc-prow')
      assert.equal(rows.length, plan.groups.reduce((n, g) => n + g.rows.length, 0))
      for (const r of Array.from(rows)) {
        assert.match(r.dataset.flip ?? '', /^L:t:\d+$/u)
        assert.ok(r.hasAttribute('data-fold'))
        assert.ok(r.getAttribute('aria-label')?.startsWith('Task '))
        assert.equal(r.querySelectorAll('.aidlc-rail i').length, 8, 'eight gate pills')
      }
      assert.equal(left.querySelectorAll('.aidlc-reqrow').length, plan.requirements!.rows.length)
      assert.equal(!!left.querySelector('[data-act="openplan"]'), !!plan.planFile, 'the plan file link shows once the file exists')
      assert.ok(left.querySelector('[data-flip="L:health"] [data-open="log"]'))
      // a row selects its task; the plan column marks it
      await m.click(rows[0]!)
      assert.match(m.ui().sel ?? '', /^task:\d+$/u)
      assert.ok(m.q('[data-aidlc-id="r-left"] .aidlc-prow.aidlc-sel'))
    })
  })
  /** The first general step with a snapshot and no tasks yet (the plan is not written). */
  const notPlannedAt = (): number => stepWhere('general', f => !!f.input.snapshot && !(f.input.snapshot.tasks?.length)) ?? 1

  it('before the plan exists: "Tasks appear here once the plan is written."', async () => {
    // The real snapshot (snapshot/workspace.ts) marks no block unavailable before the plan is written; the dev
    // scenario sets a not-planned reason on plan and tasks (requests/A08c.md item 9), so it is removed here.
    const f = frameAt(`scn=general&at=${String(notPlannedAt())}&mode=full`)
    const input = structuredClone(f.input)
    assert.ok(input.snapshot, 'the step has a snapshot')
    delete input.snapshot.health.unavailable.plan
    delete input.snapshot.health.unavailable.tasks
    await withFull({ ...f, input }, WIDE, async m => {
      const left = m.q('[data-aidlc-id="r-left"]')
      assert.ok(left.querySelector('[data-flip="L:plan-empty"]'))
      assert.ok(left.textContent?.includes('Tasks appear here once the plan is written.'))
      assert.equal(left.querySelector('[data-act="openplan"]'), null, 'no plan file link before the file exists')
    })
  })
  it('before the plan exists: the empty row draws the sentence the model gives (empty or not available)', async () => {
    await withFull(frameAt(`scn=general&at=${String(notPlannedAt())}&mode=full`), WIDE, async m => {
      const empty = m.view().plan.empty
      assert.ok(empty, 'the model gives an empty sentence before the plan exists')
      const row = m.q('[data-aidlc-id="r-left"] [data-flip="L:plan-empty"]')
      assert.equal(row.textContent, empty)
    })
  })
  it('task rows arrive as the planner writes them; nothing else is replaced', async () => {
    const empty = stepWhere('general', f => !!f.input.snapshot && !(f.input.snapshot.tasks?.length)) ?? 1
    await withFull(frameAt(`scn=general&at=${String(empty)}&mode=full`), WIDE, async m => {
      const health = m.q('[data-flip="L:health"]')
      for (let at = empty + 1; at <= planAt; at++) await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`))
      assert.ok(m.qa('[data-aidlc-id="r-left"] .aidlc-prow').length >= 3)
      assert.equal(m.q('[data-flip="L:health"]'), health, 'the Health section is the same element (it glides, it is not redrawn)')
      assert.equal(m.qa('[data-aidlc-id="r-left"] [data-flip="L:plan-empty"]').filter(el => !el.classList.contains('aidlc-folding')).length, 0)
    })
  })
})

describe('a group station scrolls the plan column to its group (6.1)', () => {
  const pendingAt = stepWhere('general', f => { const ts = f.input.snapshot?.tasks ?? []; return ts.length >= 3 && ts.some(t => t.status === 'pending') })
  interface ScrollCall { el: HTMLElement; top: number }

  /**
   * jsdom has no layout: the plan column is 0 to 300 px, the group's first row at 900 to 960 px (below the
   * fold), every other box empty; the plan column's scrollTo calls are recorded. Returns the calls and the restore function.
   */
  function stubScroll(firstRow: string): { calls: ScrollCall[]; restore: () => void } {
    const proto = env.window.HTMLElement.prototype as unknown as Record<string, unknown>
    const savedRect = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')
    const savedTo = Object.getOwnPropertyDescriptor(proto, 'scrollTo')
    const calls: ScrollCall[] = []
    const rect = (top: number, bottom: number): DOMRect => ({ left: 0, right: 288, width: 288, top, bottom, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    proto.getBoundingClientRect = function (this: HTMLElement): DOMRect {
      if (this.dataset.aidlcId === 'r-left') return rect(0, 300)
      if (this.dataset.flip === firstRow) return rect(900, 960)
      return rect(0, 0)
    }
    proto.scrollTo = function (this: HTMLElement, o?: ScrollToOptions): void { if (this.dataset.aidlcId === 'r-left') calls.push({ el: this, top: o?.top ?? 0 }) }
    const put = (k: string, d: PropertyDescriptor | undefined): void => { if (d) Object.defineProperty(proto, k, d); else delete proto[k] }
    return { calls, restore: () => { put('getBoundingClientRect', savedRect); put('scrollTo', savedTo) } }
  }

  /** The first pending task of a frame (the group's first row: the model lists the group in task order). */
  const firstPending = (f: Frame): number => f.input.snapshot!.tasks!.find(t => t.status === 'pending')!.id

  it("three columns: selecting the pending group brings its first task's row into view; closing does not scroll", async () => {
    assert.ok(pendingAt, 'the general scenario has pending tasks')
    const f = frameAt(`scn=general&at=${String(pendingAt)}&mode=full`)
    const s = stubScroll(`L:t:${String(firstPending(f))}`)
    try {
      await withFull(f, { ...WIDE, sel: 'group:pending' }, async m => {
        assert.equal(m.view().inspector.selection?.kind, 'group')
        assert.equal(s.calls.length, 1, 'one scroll for the selection')
        assert.equal(s.calls[0]!.el.dataset.aidlcId, 'r-left', 'only the plan column scrolls')
        assert.equal(s.calls[0]!.top, 660, "nearest: the row's bottom edge comes to the column's bottom edge")
        await m.click('[data-act="closesel"]')
        assert.equal(s.calls.length, 1, 'closing the selection does not scroll')
      })
    } finally { s.restore() }
  })

  it('860 to 1179 with the drawer closed: nothing scrolls', async () => {
    assert.ok(pendingAt, 'the general scenario has pending tasks')
    const f = frameAt(`scn=general&at=${String(pendingAt)}&mode=full`)
    const s = stubScroll(`L:t:${String(firstPending(f))}`)
    try {
      await withFull(f, { paneWidth: 1100, mapBox: BOXES[2]!.box, drawer: false, sel: 'group:pending' }, async m => {
        assert.equal(m.view().layout, 'drawer')
        assert.equal(m.view().inspector.selection?.kind, 'group')
        assert.equal(s.calls.length, 0, 'the column is hidden')
      })
    } finally { s.restore() }
  })
})

describe('the inspector (5.8)', () => {
  it('default: tasks in flight and the six latest entries; a selection swaps in at once; close returns', async () => {
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), WIDE, async m => {
      const insp = m.view().inspector
      const box = m.q('[data-aidlc-id="r-insp"]')
      assert.equal(!!box.querySelector('[data-flip="I:h-tif"]'), !!insp.flight)
      if (insp.flight) assert.equal(box.querySelectorAll('[data-flip^="I:t:"]').length, insp.flight.rows.length)
      assert.ok(box.querySelector('[data-flip="I:h-recent"]'))
      const entries = box.querySelectorAll('[data-flip="I:w-recent"] .aidlc-hist > div')
      assert.equal(entries.length, Math.max(1, insp.recent.entries.length))
      assert.ok(insp.recent.entries.length <= 6)
      // select the orchestrator from the map
      await m.click('[data-aidlc-id="r-nodes"] [data-key="orch"]')
      assert.equal(m.q('[data-aidlc-id="r-insp"] .aidlc-dt-title').textContent, 'Orchestrator')
      assert.equal(m.q('[data-aidlc-id="r-insp"] .aidlc-dt-k').textContent, 'Main agent of this session')
      assert.equal(m.qa('[data-aidlc-id="r-insp"] .aidlc-folding').length, 0, 'the swap mark is gone once the column has settled')
      await m.click('[data-act="closesel"]')
      assert.ok(m.q('[data-aidlc-id="r-insp"] [data-flip="I:h-recent"]'))
    })
  })
})

describe('a block that comes back while it folds is drawn new (mockup morph; A09 round 2 jump probe)', () => {
  /** Rows in "Tasks in flight" at a general step, derived as the pane derives them. */
  const flightAt = (at: number): number => {
    const f = frameAt(`scn=general&at=${String(at)}&mode=full`)
    return derive(f.input, { ...DEFAULT_UI }, f.now, null).view.inspector.flight?.rows.length ?? 0
  }
  const general = (at: number): Frame => frameAt(`scn=general&at=${String(at)}&mode=full`)
  const rowsIn = (el: Element): string[] => Array.from(el.querySelectorAll<HTMLElement>('[data-flip^="I:t:"]')).map(r => r.dataset.flip ?? '')

  it('"Tasks in flight" empties and fills again while it folds: a new block grows in, the old one folds on with its old row', async () => {
    let gone: number | null = null
    for (let at = planAt + 1; at <= 80 && gone === null; at++) if (flightAt(at) === 0 && flightAt(at - 1) > 0) gone = at
    assert.ok(gone !== null, 'the general scenario empties "Tasks in flight" (task 45 closes before task 46 starts)')
    let back: number | null = null
    for (let at = gone + 1; at <= 80 && back === null; at++) if (flightAt(at) > 0) back = at
    assert.ok(back !== null, 'and fills it again')
    const out = gone, inAgain = back
    // jsdom has no layout: every box is 20 px unless the engine drew a height; the engine's frames never run
    // here, so a block that starts folding is still folding at the next push
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : 20 } })
    try {
      await withFull(general(out - 1), WIDE, async m => {
        const insp = (): HTMLElement => m.q('[data-aidlc-id="r-insp"]')
        const before = rowsIn(insp().querySelector('[data-flip="I:w-tif"]')!)
        assert.ok(before.length > 0)
        await m.push(general(out))
        assert.equal(m.view().inspector.flight, null)
        const folding = insp().querySelector<HTMLElement>('[data-key="I:w-tif"]')
        assert.ok(folding?.classList.contains('aidlc-folding'), 'the emptied block folds out where it was')
        await m.push(general(inAgain))
        // each copy carries its presence key as its motion key too (a copy drawn again must be new to the settle)
        const copies = (base: string): HTMLElement[] => Array.from(insp().querySelectorAll<HTMLElement>(`[data-flip="${base}"], [data-flip^="${base}~"]`))
        const blocks = copies('I:w-tif')
        assert.deepEqual(blocks.map(b => b.dataset.key), ['I:w-tif', 'I:w-tif~1'], 'the old block is not revived')
        assert.deepEqual(blocks.map(b => b.dataset.flip), ['I:w-tif', 'I:w-tif~1'], 'each copy has its own motion key')
        assert.ok(blocks[0]!.classList.contains('aidlc-folding'), 'the old block folds on')
        assert.ok(!blocks[1]!.classList.contains('aidlc-folding'), 'the new block grows in')
        assert.deepEqual(rowsIn(blocks[0]!), before, 'the old block keeps the row that left')
        assert.deepEqual(rowsIn(blocks[1]!), m.view().inspector.flight!.rows.map(r => `I:t:${String(r.id)}`), 'the new block holds only the rows in flight now')
        const heads = copies('I:h-tif')
        assert.deepEqual(heads.map(h => h.dataset.key), ['I:h-tif', 'I:h-tif~1'])
        assert.deepEqual(heads.map(h => h.dataset.flip), ['I:h-tif', 'I:h-tif~1'])
        // order: the folding copies stay right after the node they followed, then the new block, then Recent
        const order = Array.from(insp().querySelectorAll<HTMLElement>('h3[data-flip]')).map(h => h.dataset.key)
        assert.deepEqual(order, ['I:h-tif', 'I:h-tif~1', 'I:h-recent'])
      })
    } finally {
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  })
})

describe('a reordered keyed list in a bare motion column (model-independent)', () => {
  const FRAMES = { now: () => 0, raf: () => 1, caf: () => undefined }
  const line = (key: string, at: number): LogEntry => ({ key, at, time: '10:00', text: `line ${key}`, kind: 'gate' })

  function Column({ engine, entries }: { engine: MotionEngine; entries: readonly LogEntry[] }) {
    useLayoutEffect(() => { engine.arm() })
    return (
      <MotionContext.Provider value={engine}>
        <MotionColumn engine={engine} data-aidlc-id="r-insp"><KeyedHistory entries={entries} empty="Nothing yet." prefix="I:e" /></MotionColumn>
      </MotionContext.Provider>
    )
  }

  it('a line moved to the top: its new copy enters from 0 with its own motion key, the old copy folds in place, the others do not move', async () => {
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const root = createRoot(host)
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : 20 } })
    try {
      const a = line('a', 5), b = line('b', 4), c = line('c', 3), d = line('d', 2), e = line('e', 1)
      await act(async () => { root.render(<Column engine={engine} entries={[a, b, c, d, e]} />) })
      await act(async () => { root.render(<Column engine={engine} entries={[a, b, c, d, e]} />) })
      // d is re-stamped: the model sorts it to the top, above the three lines it passes
      await act(async () => { root.render(<Column engine={engine} entries={[{ ...d, at: 6 }, a, b, c, e]} />) })
      const rows = Array.from(host.querySelectorAll<HTMLElement>('.aidlc-hist > div'))
      assert.deepEqual(rows.map(r => r.dataset.key), ['I:e:d~1', 'I:e:a', 'I:e:b', 'I:e:c', 'I:e:d', 'I:e:e'])
      const fresh = rows[0]!, old = rows[4]!
      assert.equal(fresh.dataset.flip, 'I:e:d~1', 'the new copy has its own motion key')
      assert.ok(fresh.style.height !== '' && parseFloat(fresh.style.height) < 20, `the new copy enters from 0 at commit, not drawn at full height (height ${fresh.style.height || 'unset'})`)
      assert.ok(old.classList.contains('aidlc-folding'), 'the old copy folds where it was')
      assert.ok(parseFloat(old.style.height) > 0, 'from its own height')
      for (const r of rows.slice(1, 4)) assert.equal(r.style.height, '', `${r.dataset.key ?? ''} does not move by itself (layout carries it)`)
      const flips = rows.map(r => r.dataset.flip ?? '')
      assert.equal(new Set(flips).size, flips.length, `no two rows share a motion key: ${flips.join(', ')}`)
    } finally {
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
      await act(async () => { root.unmount() }); host.remove(); engine.dispose()
    }
  })
})

describe('a task row added inside a block that is still growing in keeps its own motion (L8 v1: I:t:43 in r-right)', () => {
  // "Tasks in flight" appears with task 41; one step later (0.2 s at speed 4) task 43 starts while the block
  // is still growing in, and one step after that task 42 starts above 43. Each later row grows from 0 with a
  // motion of its own and the block follows it (engine.ts follow and settle), so 43 never moves by a row in
  // one frame. Before the engine had nested motion, 42 and 43 were drawn at full height at once inside the
  // block and 43 moved 50 px in one frame (L8 v1).
  const FRAMES = { now: () => 0, raf: () => 1, caf: () => undefined }
  const ROW_H = 50
  const task = (id: number): PlanRowView => ({ key: `t${String(id)}`, id, title: `Task ${String(id)}`, rail: [], word: 'Running', tone: 'run', selected: false, aria: `Task ${String(id)}` })
  const viewOf = (ids: readonly number[]): PaneView => ({
    inspector: {
      selection: null,
      close: 'Close',
      units: null,
      flight: ids.length ? { title: 'Tasks in flight', count: String(ids.length), rows: ids.map(task) } : null,
      recent: { title: 'Recent', entries: [], empty: 'Nothing yet.' },
    },
  }) as unknown as PaneView
  const commands = { open: () => undefined, setUi: () => undefined } as unknown as PaneCommands

  function Right({ engine, ids }: { engine: MotionEngine; ids: readonly number[] }) {
    useLayoutEffect(() => { engine.arm() })
    return (
      <MotionContext.Provider value={engine}>
        <PaneCommandsContext.Provider value={commands}>
          <div data-aidlc-id="r-right">
            <MotionColumn engine={engine}><div data-aidlc-id="r-insp"><Inspector view={viewOf(ids)} /></div></MotionColumn>
          </div>
        </PaneCommandsContext.Provider>
      </MotionContext.Provider>
    )
  }

  /** jsdom has no layout: a task row is 50 px, a Recent line 20, a heading 24, a box the sum of its children, unless the engine drew a height. */
  function laidOut(this: HTMLElement): number {
    if (this.style.height) return parseFloat(this.style.height)
    const f = this.dataset.flip ?? ''
    if (f.startsWith('I:t:')) return ROW_H
    if (f.startsWith('I:e:')) return 20
    if (this.tagName === 'H3') return 24
    let h = 0
    for (const c of Array.from(this.children)) h += (c as HTMLElement).offsetHeight
    return h
  }

  it('task 43 joins while the block grows in, then 42 above it: each grows from 0 on its own motion, the block follows, nothing jumps', async () => {
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const root = createRoot(host)
    // no paddings or margins: an entering block is drawn at exactly its motion value
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false, measure: { box: el => ({ H: el.offsetHeight, pt: 0, pb: 0, mt: 0, mb: 0 }) } })
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return laidOut.call(this) } })
    const render = async (ids: readonly number[]): Promise<void> => { await act(async () => { root.render(<Right engine={engine} ids={ids} />) }) }
    const row = (id: number): HTMLElement => { const r = host.querySelector<HTMLElement>(`[data-flip="I:t:${String(id)}"]`); assert.ok(r, `row ${String(id)} drawn`); return r }
    const block = (): HTMLElement => { const b = host.querySelector<HTMLElement>('[data-flip="I:w-tif"]'); assert.ok(b, 'the block is drawn'); return b }
    const rowsDrawn = (): number => Array.from(block().querySelectorAll<HTMLElement>('[data-flip^="I:t:"]')).reduce((s, r) => s + r.offsetHeight, 0)
    let t = 0
    const frames = (n: number): void => { for (let i = 0; i < n; i++) { t += 10; engine.frame(t) } }
    try {
      await render([])
      // 1. the block appears with task 41: the block grows in, the row is part of it (created in the same settle)
      await render([41])
      const tif = engine.itemOf(block())
      assert.ok(tif && tif.mode === 'enter', 'the block grows in')
      assert.equal(tif.cur, 0)
      assert.equal(engine.itemOf(row(41)), undefined, 'a row of a block created in the same settle is drawn inside its clip')
      frames(2)
      assert.equal(engine.itemOf(block()), tif, 'the block is still growing in')
      // 2. task 43 starts while the block is still growing in
      await render([41, 43])
      const r43 = engine.itemOf(row(43))
      assert.ok(r43 && r43.mode === 'enter', 'task 43 gets its own motion (never drawn at full height at once)')
      assert.equal(r43.cur, 0, 'from 0')
      assert.equal(parseFloat(row(43).style.height), 0, 'drawn at 0 in the commit frame')
      assert.equal(engine.itemOf(block()), tif, 'the block keeps growing in (same motion)')
      assert.ok(Math.abs(tif.tgt - rowsDrawn()) < 0.05, `the block aims at its rows as drawn (target ${String(tif.tgt)}, rows ${String(rowsDrawn())})`)
      frames(2)
      assert.equal(engine.itemOf(block()), tif, 'the block is still growing in when task 42 starts')
      assert.ok(r43.cur > 0 && r43.cur < ROW_H, `task 43 is part way in (${String(r43.cur)})`)
      // 3. task 42 starts above 43
      const cur43 = r43.cur
      const top43 = row(41).offsetHeight
      await render([41, 42, 43])
      assert.deepEqual(Array.from(block().querySelectorAll<HTMLElement>('[data-flip^="I:t:"]')).map(r => r.dataset.flip), ['I:t:41', 'I:t:42', 'I:t:43'])
      const r42 = engine.itemOf(row(42))
      assert.ok(r42 && r42.mode === 'enter', 'task 42 gets its own motion')
      assert.equal(r42.cur, 0, 'from 0')
      assert.equal(parseFloat(row(42).style.height), 0, 'drawn at 0 in the commit frame')
      assert.equal(engine.itemOf(row(43)), r43, 'task 43 keeps its motion')
      assert.equal(r43.cur, cur43, 'from where it was drawn')
      assert.ok(parseFloat(row(43).style.height) < ROW_H, 'and is not drawn at full height')
      assert.equal(row(41).offsetHeight + row(42).offsetHeight, top43, 'task 43 does not move in the commit frame')
      assert.equal(engine.itemOf(block()), tif, 'the block keeps growing in')
      assert.ok(Math.abs(tif.tgt - rowsDrawn()) < 0.05, `the block aims at its rows as drawn (target ${String(tif.tgt)}, rows ${String(rowsDrawn())})`)
      // 4. to the end: no drawn height or row edge moves more than the column budget (5 px) in one frame
      const sample = (): Record<'block' | 'top43' | 'h42' | 'h43', number> => ({ block: block().offsetHeight, top43: row(41).offsetHeight + row(42).offsetHeight, h42: row(42).offsetHeight, h43: row(43).offsetHeight })
      let prev = sample()
      let n = 0
      while (engine.size > 0) {
        assert.ok(++n < 3000, 'every motion lands')
        frames(1)
        const now = sample()
        for (const k of ['block', 'top43', 'h42', 'h43'] as const) assert.ok(Math.abs(now[k] - prev[k]) <= 5.01, `${k} moved ${String(now[k] - prev[k])} px in one frame (frame ${String(n)})`)
        if (engine.itemOf(block()) === tif) assert.ok(Math.abs(tif.tgt - rowsDrawn()) < 0.5, `frame ${String(n)}: the block follows its rows (target ${String(tif.tgt)}, rows ${String(rowsDrawn())})`)
        prev = now
      }
      for (const el of [block(), row(41), row(42), row(43)]) assert.equal(el.style.height, '', `${el.dataset.flip ?? ''} landed with its own styles back`)
      assert.equal(block().offsetHeight, 3 * ROW_H)
    } finally {
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
      await act(async () => { root.unmount() }); host.remove(); engine.dispose()
    }
  })
})

describe('a leaving row draws from its captured item (A09 parity round 2: r-left 19 px Health jump)', () => {
  it('the first requirements arrive: the old empty row folds on with its sentence and its height', async () => {
    const reqsAt = (f: Frame): number => f.input.snapshot?.requirements?.length ?? 0
    const first = stepWhere('general', f => reqsAt(f) > 0)
    assert.ok(first !== null && first > 1, 'the general scenario writes its first requirements after step 1')
    const before = frameAt(`scn=general&at=${String(first - 1)}&mode=full`)
    assert.ok(before.input.snapshot && reqsAt(before) === 0, 'the step before has a snapshot and no requirements')
    // jsdom has no layout: every box is 20 px unless the engine drew a height (as in the test above)
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : 20 } })
    try {
      await withFull(before, WIDE, async m => {
        const sentence = m.view().plan.requirements?.empty
        assert.ok(sentence, 'the requirements empty sentence shows before the first requirement')
        const left = (): HTMLElement => m.q('[data-aidlc-id="r-left"]')
        assert.equal(left().querySelector('[data-flip="L:req-empty"]')?.textContent, sentence)
        await m.push(frameAt(`scn=general&at=${String(first)}&mode=full`))
        assert.equal(m.view().plan.requirements?.empty, null, 'the model clears the empty sentence in this push')
        const old = left().querySelector<HTMLElement>('[data-flip="L:req-empty"]')
        assert.ok(old, 'the old empty row is still drawn while it folds')
        assert.ok(old.classList.contains('aidlc-folding'), 'it folds out where it was')
        assert.equal(old.textContent, sentence, 'it still shows the empty sentence (drawn from its captured item)')
        assert.ok(parseFloat(old.style.height) > 0, 'it folds from its own height (a 0 px row would end its fold at once)')
        const rows = Array.from(left().querySelectorAll<HTMLElement>('[data-flip^="L:q:"]'))
        assert.equal(rows.length, m.view().plan.requirements!.rows.length, 'the new requirement rows are drawn')
        assert.ok(rows.length > 0 && rows.every(r => !r.classList.contains('aidlc-folding')))
      })
    } finally {
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  })
})

describe('the layers content', () => {
  /** Live scripted actions with spies on the ones that leave the pane. */
  function spied(query: string): { actions: PaneActions; calls: string[]; dispose: () => void; frame: Frame } {
    const live = liveAt(query)
    const calls: string[] = []
    const actions: PaneActions = { ...live.actions, openAgent: id => { calls.push(`agent:${id}`) }, openFile: p => { calls.push(`file:${p}`) } }
    return { actions, calls, dispose: () => { live.source.dispose() }, frame: live.frame }
  }

  it('Task: the full gate list (all eight rows), the agents on the task', async () => {
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), WIDE, async m => {
      const st = m.qa<HTMLElement>('[data-aidlc-id="r-nodes"] .aidlc-n-st').find(el => el.dataset.sel?.startsWith('task:'))!
      await m.click(st)
      const box = m.q('[data-aidlc-id="r-insp"]')
      assert.equal(box.querySelectorAll('.aidlc-gr').length, 8, 'the inspector has room for every gate')
      assert.ok(box.textContent?.includes('Agents on this task'))
    })
  })

  it('Agent: status, model, tokens, elapsed, started by, history; the conversation button opens it', async () => {
    const s = spied(`scn=general&at=${String(planAt)}&mode=full`)
    try {
      await withFull(s.frame, WIDE, async m => {
        const ag = m.qa<HTMLElement>('[data-aidlc-id="r-nodes"] .aidlc-n-ag')[0]
        assert.ok(ag, 'an agent is on the map')
        await m.click(ag)
        const sel = m.view().inspector.selection
        assert.equal(sel?.kind, 'agent')
        const box = m.q('[data-aidlc-id="r-insp"]')
        assert.ok(box.querySelectorAll('.aidlc-kv .aidlc-pill').length >= 3)
        assert.ok(box.textContent?.includes('Started by'))
        await m.click('[data-act="openagent"]')
        assert.deepEqual(s.calls, [`agent:${sel!.kind === 'agent' ? sel!.agentId : ''}`])
      }, s.actions)
    } finally { s.dispose() }
  })

  it('Requirement: cited by, and the covering tests fetched when it opens', async () => {
    const s = spied(`scn=general&at=${String(planAt)}&mode=full`)
    try {
      await withFull(s.frame, WIDE, async m => {
        const req = m.q('[data-aidlc-id="r-left"] .aidlc-reqrow')
        await m.click(req)
        await m.settle()
        const box = m.q('[data-aidlc-id="r-insp"]')
        assert.ok(box.textContent?.includes('Cited by'))
        assert.ok(box.textContent?.includes('Covering tests'))
        const tests = Array.from(box.querySelectorAll('.aidlc-muted')).at(-1)
        assert.ok((tests?.textContent ?? '').length > 0, 'the covering tests arrived')
      }, s.actions)
    } finally { s.dispose() }
  })

  it("Requirements, Activity (with its filter chips) and a group station's list", async () => {
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), { ...WIDE, sel: 'reqs' }, async m => {
      const box = m.q('[data-aidlc-id="r-insp"]')
      assert.equal(box.querySelector('.aidlc-dt-title')?.textContent, 'Requirements')
      assert.equal(box.querySelectorAll('.aidlc-reqrow').length, m.view().plan.requirements!.rows.length)
    })
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), { ...WIDE, sel: 'log' }, async m => {
      const chips = m.qa('[data-aidlc-id="r-insp"] .aidlc-chips button')
      assert.deepEqual(chips.map(c => c.textContent), ['All', 'Agents', 'Gates', 'You'])
      assert.equal(chips[0]!.getAttribute('aria-pressed'), 'true')
      await m.click('[data-act="filter-gates"]')
      assert.equal(m.ui().actFilter, 'gates')
      assert.equal(m.q('[data-act="filter-gates"]').getAttribute('aria-pressed'), 'true')
    })
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), { ...WIDE, sel: 'group:pending' }, async m => {
      const sel = m.view().inspector.selection
      assert.equal(sel?.kind, 'group')
      assert.equal(m.qa('[data-aidlc-id="r-insp"] .aidlc-prow').length, sel!.kind === 'group' ? sel!.rows.length : -1)
    })
  })

  it('campaign: units in flight in stable slots; a unit opens with its evidence; a module lists its units', async () => {
    assert.ok(runningCampaign, 'the translation scenario reaches a running campaign')
    const s = spied(`scn=translation&at=${String(runningCampaign)}&mode=full`)
    try {
      await withFull(s.frame, WIDE, async m => {
        const box = m.q('[data-aidlc-id="r-insp"]')
        assert.ok(box.querySelector('[data-flip="I:h-units"]'), 'Units in flight')
        assert.ok(box.querySelector('[data-flip="I:b:0"]'), 'the first bench slot')
        assert.ok(m.q('[data-aidlc-id="r-left"] [data-flip="L:camp"]'), 'the plan column opens with the campaign')
        const unit = box.querySelector<HTMLElement>('button.aidlc-urow[data-flip^="I:b:"]')!
        assert.ok(unit, 'a unit on the bench')
        await m.click(unit)
        await m.settle()
        assert.equal(m.view().inspector.selection?.kind, 'unit')
        const detail = m.q('[data-aidlc-id="r-insp"]')
        assert.match(detail.textContent ?? '', /Evidence: /u)
        assert.ok(detail.querySelector('.aidlc-ut.aidlc-big'), 'the five-step track with labels')
        assert.ok(detail.textContent?.includes('Golden pairs'))
        assert.notEqual(detail.querySelector('.aidlc-facts dd')?.textContent, '–', 'the evidence arrived')
      }, s.actions)
      const mod = s.frame.input.snapshot!.campaign!.modules[0]!.id
      await withFull(s.frame, { ...WIDE, sel: `mod:${mod}` }, async m => {
        const detail = m.q('[data-aidlc-id="r-insp"]')
        const sel = m.view().inspector.selection
        assert.equal(sel?.kind, 'mod')
        assert.ok((detail.querySelector('.aidlc-dt-title')?.textContent ?? '').length > 0)
        assert.ok(detail.textContent?.includes('verified'))
        // A08d's module view (mockup detailHTML 'mod'): every unit of the module is a row (grouped cells above 600 units)
        if (sel?.kind === 'mod' && !sel.detail.grouped) {
          const rows = detail.querySelectorAll('button.aidlc-urow').length
          assert.equal(rows, Math.max(sel.units.length, Array.from(sel.detail.cells).length), 'one row per unit of the module')
        } else assert.ok(detail.querySelector('.aidlc-cells'), "the module's grouped cells")
      }, s.actions)
    } finally { s.dispose() }
  })
})

describe('keyboard focus survives the inspector swap (defect pass 6 R3-1)', () => {
  it("a row of the open view that opens another selection hands focus to the new close button; closing returns it to a row that opens it", async () => {
    await withFull(frameAt(`scn=general&at=${String(planAt)}&mode=full`), { ...WIDE, sel: 'group:pending' }, async m => {
      const doc = env.window.document
      const row = m.q<HTMLButtonElement>('[data-aidlc-id="r-insp"] .aidlc-prow[data-open]')
      const target = row.dataset.open!
      await act(async () => { row.focus() })
      await m.click(row)
      assert.equal(m.ui().sel, target)
      const closeBtn = m.q<HTMLButtonElement>('[data-act="closesel"]')
      assert.equal(doc.activeElement, closeBtn, 'the new view takes focus at its close button')
      await m.click(closeBtn)
      assert.equal(m.ui().sel, null)
      const back = doc.activeElement as HTMLElement
      assert.notEqual(back, doc.body, 'focus never falls to the page')
      assert.ok(back.dataset.open === target || back.dataset.sel === target, 'focus is on a control that opens the closed selection')
      assert.ok(!back.classList.contains('aidlc-folding') && back.tabIndex >= 0)
    })
  })
})

describe('a control that folds out is out of the Tab order (defect pass 6 R3-2)', () => {
  it("the Why this order summary has no tab stop while it folds out", async () => {
    const at = stepWhere('general', f => !!f.input.snapshot?.plan?.file && (f.input.snapshot.tasks?.length ?? 0) >= 1)
    assert.ok(at !== null, 'the general scenario reaches a written plan with tasks')
    const f = frameAt(`scn=general&at=${String(at)}&mode=full`)
    // jsdom has no layout: every box is 20 px unless the engine drew a height, so a fold lasts
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : 20 } })
    try {
      await withFull(f, WIDE, async m => {
        const left = (): HTMLElement => m.q('[data-aidlc-id="r-left"]')
        const sum = left().querySelector<HTMLElement>('details.aidlc-whyo > summary')
        assert.ok(sum, 'the disclosure is drawn')
        assert.equal(sum.getAttribute('tabindex'), null, 'at rest the summary keeps its own tab stop')
        // the tasks go: the empty sentence replaces the disclosure, which folds out where it was
        await m.push({ ...f, input: { ...f.input, snapshot: { ...f.input.snapshot!, tasks: [] } } })
        const old = left().querySelector<HTMLElement>('details.aidlc-whyo')
        assert.ok(old && old.classList.contains('aidlc-folding'), 'the disclosure folds out')
        assert.equal(old.querySelector('summary')?.getAttribute('tabindex'), '-1')
      })
    } finally {
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  })
})

describe('the parked section in the plan column (live L8 and L11: no horizontal scrollbar)', () => {
  it("bleeds 14 px, the column padding, never 16; rows inset 14 px, heading 22 px", async () => {
    const at = stepWhere('translation', f => (derive(f.input, { ...DEFAULT_UI, ...WIDE }, f.now, null).view.plan.parked?.rows.length ?? 0) > 0)
    assert.ok(at !== null, 'the translation scenario parks a unit')
    await withFull(frameAt(`scn=translation&at=${String(at)}&mode=full`), WIDE, async m => {
      const sec = m.q('[data-aidlc-id="r-left"] section[data-flip="L:park"]')
      assert.equal(sec.style.marginLeft, '-14px')
      assert.equal(sec.style.marginRight, '-14px')
      assert.equal(sec.style.marginBottom, '18px')
      assert.ok(!(sec.getAttribute('style') ?? '').includes('-16px'))
      const head = sec.querySelector<HTMLElement>('.aidlc-cl-head')!
      assert.equal(head.style.paddingLeft, '22px')
      assert.equal(head.style.paddingRight, '22px')
      const row = sec.querySelector<HTMLElement>('button.aidlc-urow')!
      assert.ok(row, 'a parked unit row')
      assert.equal(row.parentElement!.style.paddingLeft, '14px')
      assert.equal(row.parentElement!.style.paddingRight, '14px')
    })
  })
})
