/**
 * A column whose width changes outside a React commit (L8 v1, full-screen general at speed 4 in the app):
 * the plan column's scrollbar appears as rows grow past its height, its 277 px content wraps a requirement
 * title again, and L:health with every requirement row below moved 18 to 22 px in one frame. width.ts
 * settles the column again from what was painted: a row that wraps again glides from its painted height,
 * a moving row is retargeted to its natural size at the new width (it lands where it is), nothing moves
 * with motion off or while the column is hidden, and the column is never left pinned. Both the plan
 * column (observing r-left) and the inspector (observing r-insp) are wired.
 *
 * And a commit is measured at the width that was painted (A09 parity round 6, full-screen general at
 * speed 2 in the 1440 harness: REQ-002 to REQ-006 and L:health 15 to 18 px in one frame). Rows a commit
 * adds stand at full height until the settle draws them at 0; for that one measuring layout the scrollbar
 * is there and a row at rest is measured with one more line, which nothing ever paints. The plan column is
 * held at the painted width from just before its snapshot until its settle is done, so no row at rest is
 * given a glide to a height it does not have.
 *
 * And a scrollbar is sticky (parity round 6, second run: the same rows 18 to 21 px down in the first frame
 * after a commit, 18 px back in the next). The browser starts a layout from the scrollbar state the last
 * layout left and drops an auto scrollbar only when the content fits at the narrower width; the settle's
 * measuring layout switches it on. The hold ends with a layout read while pinned, a width check that finds
 * only a sticky scrollbar settles nothing, and rows that grow past the column's height with no commit are
 * settled in the frame that does it.
 *
 * jsdom has no layout and no ResizeObserver: a fake observer is installed and fired by hand, a column's
 * width is a test variable (or the pinned inline width while the guard reads what was painted; 20 px less
 * while a test says the scrollbar is drawn), and a row marked to wrap is 20 px at 250 px and wider, 38 px
 * below (one more line), unless the engine drew it. For the sticky scrollbar the layout is modelled as the
 * browser's (`model`): the scroller keeps a scrollbar flag between layouts; every layout read lays out
 * with the current flag, switches it on when the rows are taller than the column's height, and off only
 * when they fit at the width the flag gives (the pinned width while the column is pinned).
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it } from 'node:test'
import { act, useLayoutEffect, useRef } from 'react'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionColumn, MotionContext } from '../../src/pane/motion/react.js'
import { rewrapSettle, useWidthSettle, WidthPin } from '../../src/pane/components/full/width.js'
import { BOXES, frameAt, withFull, type Frame } from './host.js'

after(() => { env.cleanup() })

const FRAMES = { now: () => 0, raf: () => 1, caf: () => undefined }
const LEFT = '[data-aidlc-id="r-left"]'
const INSP = '[data-aidlc-id="r-insp"]'

/* ------------------------------------------------------------ fake layout */

let layoutW = 260
/** When set: the scroller's scrollbar is drawn (20 px of its content width) while this says so, read at every layout. */
let bar: ((scroller: HTMLElement) => boolean) | null = null

/**
 * The width a row is laid out at: a pinned inline width on the way up to its column's scroller, else the
 * layout's, less the scrollbar while it is drawn.
 */
function widthOf(el: HTMLElement): number {
  for (let p: HTMLElement | null = el; p; p = p.parentElement) {
    if (p.style.width) return parseFloat(p.style.width)
    if (p.matches(`${LEFT}, ${INSP}`)) return bar?.(p) || (sticky !== null && sticky.box === p && sticky.on) ? layoutW - 20 : layoutW
  }
  return layoutW
}

/**
 * The browser's scrollbar (see the file comment): `on` is kept between layouts. `h` is the column's height,
 * `tops` (when set) records where row "b" stands at every layout read.
 */
interface Sticky { box: HTMLElement; h: number; on: boolean; tops: number[] | null }
let sticky: Sticky | null = null

function rowH(el: HTMLElement): number {
  return el.style.height ? parseFloat(el.style.height) : (wraps(el) && widthOf(el) < 250 ? 38 : 20)
}

/** One layout: with the flag as the last layout left it; on when the rows overflow, off only when they fit so. */
function layout(): void {
  const m = sticky
  if (!m || !m.box.isConnected) return
  const rows = Array.from(m.box.querySelectorAll<HTMLElement>('[data-flip]'))
  const content = rows.reduce((n, r) => n + rowH(r), 0)
  if (m.on) { if (content <= m.h) m.on = false } else if (content > m.h) m.on = true
  if (m.tops) { let top = 0; for (const r of rows) { if (r.dataset.flip === 'b') break; top += rowH(r) } m.tops.push(top) }
}

/** Whether the modelled scrollbar is on (read through a call, so no assertion narrows it). */
function barOn(): boolean { return sticky !== null && sticky.on }

/** Starts the scrollbar model on `box` with a column `h` px high. */
function model(box: HTMLElement, h: number): Sticky {
  const m: Sticky = { box, h, on: false, tops: null }
  sticky = m
  return m
}

function wraps(el: HTMLElement): boolean {
  const f = el.dataset.flip ?? ''
  return el.dataset.wrap !== undefined || f.startsWith('L:q:') || f.startsWith('I:e:')
}

/** The column's own box: its pinned width, else the layout's (an observer callback reads it after layout). */
function rectOf(col: HTMLElement): void {
  col.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    layout()
    const w = this.style.width ? parseFloat(this.style.width) : (sticky?.on ? layoutW - 20 : layoutW)
    return { left: 0, top: 0, right: w, bottom: 20, width: w, height: 20, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  }
}

class FakeRO {
  static readonly live = new Set<FakeRO>()
  readonly targets: Element[] = []
  constructor(private readonly cb: ResizeObserverCallback) { FakeRO.live.add(this) }
  observe(t: Element): void { this.targets.push(t) }
  unobserve(): void { /* not used by the code under test */ }
  disconnect(): void { FakeRO.live.delete(this); this.targets.length = 0 }
  /** Calls every observer of `target` with its content box (as the browser does after layout); returns how many. */
  static fire(target: Element): number {
    let n = 0
    const entry = { target, contentRect: { width: sticky?.on ? layoutW - 20 : layoutW, height: 20 } } as unknown as ResizeObserverEntry
    for (const o of [...FakeRO.live]) if (o.targets.includes(target)) { o.cb([entry], o as unknown as ResizeObserver); n++ }
    return n
  }
}

const g = globalThis as unknown as { ResizeObserver?: unknown }
const proto = env.window.HTMLElement.prototype
let savedRO: unknown
let savedH: PropertyDescriptor | undefined

beforeEach(() => {
  layoutW = 260
  bar = null
  sticky = null
  savedRO = g.ResizeObserver
  g.ResizeObserver = FakeRO
  savedH = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) { layout(); return rowH(this) },
  })
})

afterEach(() => {
  if (savedRO === undefined) delete g.ResizeObserver; else g.ResizeObserver = savedRO
  if (savedH) Object.defineProperty(proto, 'offsetHeight', savedH); else delete (proto as unknown as Record<string, unknown>).offsetHeight
  FakeRO.live.clear()
})

/* ------------------------------------------------------------ a bare column */

function Bare({ engine, rows, before }: { engine: MotionEngine; rows: readonly string[]; before?: (el: HTMLElement) => void }) {
  const col = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => { engine.arm() })
  const hold = useWidthSettle(col, engine, LEFT, before)
  return (
    <MotionContext.Provider value={engine}>
      <aside data-aidlc-id="r-left">
        <MotionColumn engine={engine} elRef={col} data-col="" onSettled={hold.unpin}>
          <WidthPin hold={hold} />
          {rows.map(k => <div key={k} data-flip={k} data-wrap={k === 'b' ? undefined : ''}>{k}</div>)}
        </MotionColumn>
      </aside>
    </MotionContext.Provider>
  )
}

async function bare(engine: MotionEngine, body: (h: { col: HTMLElement; aside: HTMLElement; row: (k: string) => HTMLElement; render: (rows: readonly string[]) => Promise<void> }) => Promise<void>, before?: (el: HTMLElement) => void): Promise<void> {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  const render = async (rows: readonly string[]): Promise<void> => { await act(async () => { root.render(<Bare engine={engine} rows={rows} before={before} />) }) }
  try {
    await render(['a', 'b'])
    const col = host.querySelector<HTMLElement>('[data-col]')!
    const aside = host.querySelector<HTMLElement>(LEFT)!
    const row = (k: string): HTMLElement => host.querySelector<HTMLElement>(`[data-flip="${k}"]`)!
    // jsdom read 0 at mount; the column gets its box and the observer's first call records 260 px
    rectOf(col)
    await act(async () => { assert.equal(FakeRO.fire(aside), 1, 'the hook observes the column scroller') })
    assert.equal(engine.itemOf(row('a')), undefined, 'recording the first width moves nothing')
    await body({ col, aside, row, render })
  } finally {
    await act(async () => { root.unmount() }); host.remove(); engine.dispose()
  }
}

describe('a width change outside a commit (L8 v1: the plan column wraps again when its scrollbar appears)', () => {
  it('a row at rest that wraps again glides from the height that was painted; the others do not move', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col, aside, row }) => {
      assert.equal(row('a').style.height, '', 'drawn at its natural height')
      layoutW = 240 // the scrollbar took 20 px: "a" needs one more line now
      await act(async () => { FakeRO.fire(aside) })
      const mv = engine.itemOf(row('a'))
      assert.ok(mv, 'the row that wraps again moves (no jump to its new height)')
      assert.equal(mv.mode, 'size')
      // jsdom reads the engine's "20.00px" back as "20px": compare the number
      assert.equal(mv.cur, 20, 'its motion starts from the height that was painted')
      assert.equal(parseFloat(row('a').style.height), 20, 'it is drawn at the height that was painted')
      assert.equal(mv.tgt, 38, 'towards its natural height at the new width')
      assert.equal(engine.itemOf(row('b')), undefined, 'a row whose height did not change does not move')
      assert.equal(row('b').style.height, '')
      assert.equal(col.style.width, '', 'the column is not left pinned')
      // the same width again (the scroller changed height only): nothing new, and no layout read
      let reads = 0
      const rect = col.getBoundingClientRect.bind(col)
      col.getBoundingClientRect = () => { reads++; return rect() }
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(engine.itemOf(row('a')), mv, 'no second motion for an unchanged width')
      assert.equal(reads, 0, 'an unchanged content width returns before reading the column')
    })
  })

  it('a row that is growing in is retargeted at the new width, so it lands where it is', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ aside, row, render }) => {
      await render(['a', 'b', 'c'])
      const c = engine.itemOf(row('c'))
      assert.ok(c && c.mode === 'enter', 'the new row grows in')
      assert.equal(c.H, 20, 'measured at 260 px')
      const cur = c.cur
      layoutW = 240
      await act(async () => { FakeRO.fire(aside) })
      const c2 = engine.itemOf(row('c'))!
      assert.equal(c2, c, 'the same motion continues')
      assert.equal(c2.H, 38, 'its natural height at the new width: it will land on it, not snap to it')
      assert.equal(c2.tgt, 38)
      assert.equal(c2.cur, cur, 'from where it is')
      assert.equal(engine.itemOf(row('a'))?.mode, 'size', 'the row at rest that wraps again glides too')
    })
  })

  it('the hook passed in runs at the new width, before the settle', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    const seen: { width: string; moving: boolean }[] = []
    let rowA: HTMLElement | null = null
    await bare(engine, async ({ aside, row }) => {
      rowA = row('a')
      layoutW = 240
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(seen.length, 1, 'called once for one width change')
      assert.equal(seen[0]!.width, '', 'after the column is unpinned')
      assert.equal(seen[0]!.moving, false, 'before the settle')
    }, el => { seen.push({ width: el.style.width, moving: rowA !== null && engine.itemOf(rowA) !== undefined }) })
  })

  it('motion off: the width is recorded and nothing moves', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => true })
    await bare(engine, async ({ col, aside, row }) => {
      layoutW = 240
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(engine.itemOf(row('a')), undefined)
      assert.equal(row('a').style.height, '')
      assert.equal(col.style.width, '')
    })
  })

  it('a hidden column (width 0) and its return: nothing moves', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ aside, row }) => {
      layoutW = 0
      await act(async () => { FakeRO.fire(aside) })
      layoutW = 240
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(engine.itemOf(row('a')), undefined, 'shown again at a new width: drawn as it is, from nothing painted')
      assert.equal(row('a').style.height, '')
    })
  })

  it('rewrapSettle returns the width to record', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col }) => {
      assert.equal(rewrapSettle(col, engine, 260), 260, 'unchanged')
      layoutW = 240
      assert.equal(rewrapSettle(col, engine, -1), 240, 'nothing recorded yet: records, settles nothing')
      assert.equal(col.style.width, '')
    })
  })
})

describe('a commit is measured at the width that was painted (parity round 6: the scrollbar of one measuring layout)', () => {
  /** The scrollbar is drawn while row "c" stands in the tree at its full height (added, not yet drawn at 0 by the settle). */
  const whileNewRowIsWhole = (s: HTMLElement): boolean => { const c = s.querySelector<HTMLElement>('[data-flip="c"]'); return c !== null && !c.style.height }

  it('a row added by a commit does not make a row at rest glide to a height it never has', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col, row, render }) => {
      bar = whileNewRowIsWhole
      const held: string[] = []
      const settle = engine.settle.bind(engine)
      engine.settle = (root, B) => { held.push(col.style.width); settle(root, B) }
      await render(['a', 'b', 'c'])
      assert.deepEqual(held, ['260px'], 'the column is settled at the width that was painted')
      assert.equal(engine.itemOf(row('a')), undefined, 'the row at rest keeps its painted height: no glide to a third line')
      assert.equal(row('a').style.height, '')
      const c = engine.itemOf(row('c'))
      assert.ok(c && c.mode === 'enter', 'the new row grows in')
      assert.equal(c.H, 20, 'towards its height at the painted width, so it lands where it is')
      assert.equal(whileNewRowIsWhole(col.parentElement!), false, 'the scrollbar of the measuring layout is gone once the row is drawn at 0')
      assert.equal(col.style.width, '', 'the column is not left pinned')
    })
  })

  it('the scrollbar really appears later: the observer still settles the column', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col, aside, row, render }) => {
      bar = whileNewRowIsWhole
      await render(['a', 'b', 'c'])
      bar = null
      layoutW = 240 // the rows grew past the column: the scrollbar is painted from now on
      await act(async () => { FakeRO.fire(aside) })
      const a = engine.itemOf(row('a'))
      assert.ok(a && a.mode === 'size', 'the row at rest glides to its new height')
      assert.equal(a.cur, 20)
      assert.equal(a.tgt, 38)
      assert.equal(engine.itemOf(row('c'))?.H, 38, 'the growing row is retargeted')
      assert.equal(col.style.width, '')
      // the next commit is held at the new painted width
      const held: string[] = []
      const settle = engine.settle.bind(engine)
      engine.settle = (root, B) => { held.push(col.style.width); settle(root, B) }
      await render(['a', 'b', 'c', 'd'])
      assert.deepEqual(held, ['240px'])
      assert.equal(col.style.width, '')
    })
  })

  it('motion off: a commit never pins the column', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => true })
    await bare(engine, async ({ col, row, render }) => {
      let writes = 0
      const mo = new env.window.MutationObserver(recs => { writes += recs.length })
      mo.observe(col, { attributes: true, attributeFilter: ['style'] })
      await render(['a', 'b', 'c'])
      await act(async () => { await Promise.resolve() })
      writes += mo.takeRecords().length
      mo.disconnect()
      assert.equal(writes, 0, 'no inline width is written on the column')
      assert.equal(col.style.width, '')
      assert.equal(engine.itemOf(row('c')), undefined)
    })
  })
})

/* ------------------------------------------------------------ the sticky scrollbar */

interface HandFrames { host: { now(): number; raf(cb: (t: number) => void): number; caf(id: number): void }; tick(t: number): void; booked(): number }

/** A frame host driven by hand: `tick(t)` runs the frame callbacks booked so far; `booked()` counts them. */
function handFrames(): HandFrames {
  let q: ((t: number) => void)[] = []
  let now = 0
  return {
    host: { now: () => now, raf: cb => { q.push(cb); return q.length }, caf: () => { q = [] } },
    tick: t => { now = t; const run = q; q = []; for (const f of run) f(t) },
    booked: () => q.length,
  }
}

describe('a scrollbar left by a measuring layout is sticky (parity round 6, second run)', () => {
  it('a commit that adds a row in a column within a line of its height leaves no scrollbar and moves no row at rest', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col, aside, row, render }) => {
      // rows a and b are 40 px; with a third row whole 60 px; with the scrollbar row a wraps: 58 px. The column is 55 px
      const m = model(aside, 55)
      layout()
      assert.equal(barOn(), false, 'at rest the rows fit')
      await render(['a', 'b', 'c'])
      assert.equal(col.style.width, '', 'the column is not left pinned')
      assert.equal(aside.style.overflowX, '', 'the scroller has its own overflow back')
      assert.equal(barOn(), false, 'the scrollbar of the measuring layout is gone when the commit is done')
      assert.equal(engine.itemOf(row('a')), undefined, 'the wrapping row at rest has no motion')
      assert.equal(row('a').style.height, '')
      assert.equal(engine.itemOf(row('c'))?.mode, 'enter', 'the new row grows in')
      assert.equal(engine.itemOf(row('c'))?.H, 20, 'towards its height at the painted width')
      // every layout from here on (the paint, an observer call, a probe): row b stands where it was painted
      const tops: number[] = []
      m.tops = tops
      layout()
      await act(async () => { FakeRO.fire(aside) })
      layout()
      assert.ok(tops.length >= 2)
      for (const top of tops) assert.equal(top, 20, 'row b does not move by a line')
      assert.equal(barOn(), false)
      assert.equal(engine.itemOf(row('a')), undefined)
    })
  })

  it('a width check that finds only a sticky scrollbar settles nothing and keeps the painted width', async () => {
    const engine = new MotionEngine({ frames: FRAMES, reduced: () => false })
    await bare(engine, async ({ col, aside, row, render }) => {
      const m = model(aside, 55)
      // a measuring layout left the scrollbar on: the next layout keeps it (58 px of rows in 55 px)
      m.on = true
      layout()
      assert.equal(barOn(), true, 'the scrollbar holds itself: with it row a has one more line')
      assert.equal(rewrapSettle(col, engine, 260, undefined, aside), 260, 'back at the painted width: that width is recorded')
      assert.equal(barOn(), false, 'the pinned layout read dropped the scrollbar')
      assert.equal(engine.itemOf(row('a')), undefined, 'no glide is started')
      assert.equal(row('a').style.height, '')
      assert.equal(col.style.width, '')
      assert.equal(aside.style.overflowX, '')
      // the same through the observer: nothing moves, and the next commit is held at the wide width
      m.on = true
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(barOn(), false)
      assert.equal(engine.itemOf(row('a')), undefined)
      const held: string[] = []
      const settle = engine.settle.bind(engine)
      engine.settle = (root, B) => { held.push(col.style.width); settle(root, B) }
      await render(['a', 'b', 'c'])
      assert.deepEqual(held, ['260px'], 'the next commit pins at the width that was painted')
      assert.equal(engine.itemOf(row('a')), undefined)
      assert.equal(col.style.width, '')
    })
  })

  it('rows that grow past the column height in a frame are settled in that frame, before any observer call', async () => {
    const fr = handFrames()
    const engine = new MotionEngine({ frames: fr.host, reduced: () => false })
    await bare(engine, async ({ aside, row, render }) => {
      model(aside, 55)
      await render(['a', 'b', 'c'])
      assert.equal(barOn(), false, 'row c starts at 0: the rows fit')
      assert.equal(engine.itemOf(row('a')), undefined)
      assert.ok(fr.booked() > 0, 'a frame is booked while row c grows in')
      let crossed = false
      for (let i = 1; i <= 400 && !crossed; i++) {
        fr.tick(i * 16)
        // the frame callback is over (motion steps, then the width check); the browser lays out for the paint
        layout()
        if (!barOn()) { assert.equal(engine.itemOf(row('a')), undefined, 'nothing moves row a while the rows fit'); continue }
        crossed = true
        const a = engine.itemOf(row('a'))
        assert.ok(a && a.mode === 'size', 'row a already has its glide when the frame callback returns')
        assert.equal(parseFloat(row('a').style.height), 20, 'it is painted at the height it had, on its way to the new one')
        assert.equal(a.tgt, 38)
        assert.equal(engine.itemOf(row('c'))?.H, 38, 'the growing row is retargeted to its height at the new width')
      }
      assert.ok(crossed, 'row c grew past the column height')
    })
  })

  it('idle: no frame callback stays booked once nothing moves', async () => {
    const fr = handFrames()
    const engine = new MotionEngine({ frames: fr.host, reduced: () => false })
    await bare(engine, async ({ aside, row, render }) => {
      model(aside, 200)
      assert.equal(fr.booked(), 0, 'nothing is booked for a column at rest')
      await act(async () => { FakeRO.fire(aside) })
      assert.equal(fr.booked(), 0, 'an observer call with nothing moving books nothing')
      await render(['a', 'b', 'c'])
      assert.ok(fr.booked() > 0, 'a frame is booked while row c grows in')
      for (let i = 1; i <= 600 && engine.size > 0; i++) fr.tick(i * 16)
      assert.equal(engine.size, 0, 'row c landed')
      assert.equal(row('c').style.height, '')
      // the frame in which the last motion landed ran the last check; nothing is booked after it
      fr.tick(601 * 16)
      assert.equal(fr.booked(), 0, 'no frame callback while idle')
      assert.equal(engine.clock.active, false)
    })
  })
})

/* ------------------------------------------------------------ wired in the full-screen layout */

function stepWhere(pred: (f: Frame) => boolean, max = 80): number | null {
  for (let at = 1; at <= max; at++) if (pred(frameAt(`scn=general&at=${String(at)}&mode=full`))) return at
  return null
}

describe('the plan column and the inspector settle a width change (full-screen layout)', () => {
  it('requirement rows in r-left and Recent rows in r-insp glide when each column narrows', async () => {
    const at = stepWhere(f => (f.input.snapshot?.tasks?.length ?? 0) >= 3 && (f.input.snapshot?.requirements?.length ?? 0) > 0) ?? 24
    await withFull(frameAt(`scn=general&at=${String(at)}&mode=full`), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const left = m.q(LEFT), insp = m.q(INSP)
      const planCol = left.firstElementChild as HTMLElement
      const inspCol = insp.querySelector<HTMLElement>(':scope > .aidlc-insp-c > div')
      assert.ok(planCol && inspCol, 'the plan column and the inspector content are drawn')
      rectOf(planCol); rectOf(inspCol)
      // the hooks read 0 at mount (jsdom has no layout): the first call records 260
      await act(async () => {
        assert.ok(FakeRO.fire(left) >= 1, 'the plan column observes r-left')
        assert.ok(FakeRO.fire(insp) >= 1, 'the inspector observes r-insp')
      })
      const live = (sel: string): HTMLElement[] => m.qa<HTMLElement>(sel).filter(el => !el.classList.contains('aidlc-folding'))
      const reqs = live(`${LEFT} [data-flip^="L:q:"]`), recent = live(`${INSP} [data-flip^="I:e:"]`)
      assert.ok(reqs.length > 0 && recent.length > 0, 'requirement rows and Recent rows are drawn')
      for (const r of [...reqs, ...recent]) assert.equal(r.style.height, '', `${r.dataset.flip ?? ''} at rest before the change`)
      layoutW = 240
      await act(async () => { FakeRO.fire(left) })
      for (const r of reqs) assert.equal(parseFloat(r.style.height), 20, `${r.dataset.flip ?? ''} glides from its painted height, never jumps to 38 px`)
      for (const r of recent) assert.equal(r.style.height, '', `${r.dataset.flip ?? ''}: only the column whose scroller changed is settled`)
      assert.equal(planCol.style.width, '')
      await act(async () => { FakeRO.fire(insp) })
      for (const r of recent) assert.equal(parseFloat(r.style.height), 20, `${r.dataset.flip ?? ''} glides from its painted height`)
      assert.equal(inspCol.style.width, '')
    })
  })
})

describe('the plan column measures a commit at the painted width (full-screen layout, parity round 6)', () => {
  it('requirement rows at rest do not move when a push adds requirement rows that bring the scrollbar for one layout', async () => {
    const reqN = (at: number): number => frameAt(`scn=general&at=${String(at)}&mode=full`).input.snapshot?.requirements?.length ?? 0
    let at: number | null = null
    for (let a = 1, n = reqN(1); a < 120 && at === null; a++) { const m = reqN(a + 1); if (n > 0 && m > n) at = a; n = m }
    assert.ok(at !== null, 'the general script adds requirements to requirements already drawn')
    await withFull(frameAt(`scn=general&at=${String(at)}&mode=full`), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const left = m.q(LEFT)
      const planCol = left.firstElementChild as HTMLElement
      rectOf(planCol)
      await act(async () => { assert.ok(FakeRO.fire(left) >= 1, 'the plan column observes r-left') })
      const rows = (): HTMLElement[] => m.qa<HTMLElement>(`${LEFT} [data-flip^="L:q:"]`).filter(el => !el.classList.contains('aidlc-folding'))
      const rest = new Set(rows())
      assert.ok(rest.size > 0, 'requirement rows are drawn')
      for (const r of rest) assert.equal(r.style.height, '', `${r.dataset.flip ?? ''} at rest before the push`)
      // the scrollbar is drawn while a requirement row added since stands in the tree at its full height
      bar = s => Array.from(s.querySelectorAll<HTMLElement>('[data-flip^="L:q:"]')).some(el => !rest.has(el) && !el.style.height)
      await m.push(frameAt(`scn=general&at=${String(at! + 1)}&mode=full`))
      const added = rows().filter(r => !rest.has(r))
      assert.ok(added.length > 0, 'the push added requirement rows')
      for (const r of added) assert.notEqual(r.style.height, '', `${r.dataset.flip ?? ''} grows in`)
      for (const r of rest) if (r.isConnected && !r.classList.contains('aidlc-folding')) assert.equal(r.style.height, '', `${r.dataset.flip ?? ''} keeps its painted height (no glide to a height it never has)`)
      assert.equal(planCol.style.width, '', 'the plan column is not left pinned')
    })
  })
})
