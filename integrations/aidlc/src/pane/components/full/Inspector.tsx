/**
 * The full-screen inspector's content (FINAL-DESIGN 5.8; mockup inspectorDefault and the selection branch
 * of renderFull). With nothing selected: "Tasks in flight" (or, in a running campaign, "Units in flight")
 * and "Recent", the six latest activity entries. With a selection: a close button and the selection's view
 * (the layers content). The inspector sits in the right column, which is one motion column: a new
 * "Recent" entry or task row grows in at its place, a row that leaves folds out where it was, and the
 * blocks below glide by layout (10 r3, r4). Selecting or closing swaps the content at once (5.8 r4, mockup
 * `B.skip.push(insp)`): the content is keyed by the selection, and on the commit that swaps it the
 * wrapper carries the engine's `folding` mark, which the right column's settle skips; the mark goes in
 * the passive effect after that settle, so live updates of the open view still grow and fold. A block or
 * row that comes back while its old copy still folds is drawn new, never revived (mockup morph). A width
 * change outside a commit (the inspector's scrollbar comes or goes) is settled from what was painted
 * (width.ts: in the frame it happens while motion is in flight, else by the observer). A row added to a block that is still growing in ("Tasks in flight" appeared a step ago, the
 * next task starts) grows from 0 on a motion of its own and the block follows it (engine.ts `follow`, and
 * `settle`: only the rows of a block created in that same settle are drawn inside its clip), so no row in
 * the block moves by a row in one frame (L8 v1 `I:t:43`; regression test in test/pane-full/layout.spec.tsx).
 *
 * Keyboard focus survives the swap (defect pass 6 R3-1): the swap removes whatever held focus inside the
 * inspector (the close button, a link of the open view), so in that same commit, before paint and without
 * scrolling, focus goes back to what opened the closed selection (the map node, timeline bar, plan row or
 * unit that names it, never a copy that folds or leaves), else to the map's or the timeline's tab stop;
 * when another selection replaces the open one, to the new view's close button. Closing with the pointer
 * moves no focus (a focused station would show its gates tip with the pointer elsewhere), and focus the
 * person holds outside the inspector is never moved.
 */

import { Fragment, memo, useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode } from 'react'
import type { BenchView, InspectorView, LogEntry, PaneView, PlanRowView } from '../../model/index.js'
import { FOLDING } from '../../motion/engine.js'
import { fitNames } from '../../motion/fit.js'
import { useMotion } from '../../motion/react.js'
import { clsSel, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Icon } from '../shell/Icon.js'
import { BenchRows } from '../campaign/index.js'
import { LayerBody } from './LayerBody.js'
import { useFreshPresence } from './leaving.js'
import { LogRow, PlanRow } from './parts.js'
import { useWidthSettle } from './width.js'

const INSP_SEL = '[data-aidlc-id="r-insp"]'

const CLOSE_ROW = { display: 'flex', justifyContent: 'flex-end', margin: '-6px -10px -18px 0' } as const
const ROWS_BOX = { margin: '6px -10px 16px' } as const
const RECENT_BOX = { marginTop: 6 } as const

const CLOSE_SEL = '[data-act="closesel"]'
/** The tab stops of the map and of the timeline (roving groups), in that order. */
const STOPS_SEL = '[data-aidlc-id="r-map"] button[data-key][tabindex="0"], button[data-seg][tabindex="0"]'
const OUT_SEL = `.${FOLDING}, ${clsSel('leave')}, [hidden]`

/**
 * Focus after a selection closed: the control that opened it, else the map's or the timeline's tab stop.
 * `opener` is the element that held focus when the selection opened (null when it was inside the
 * inspector, `inside`: then the inspector's own row for that selection comes first). A control that folds,
 * leaves, is hidden or is out of the Tab order is passed over. Returns the element that took focus.
 */
export function focusAfterClose(wrap: HTMLElement, key: string, opener: HTMLElement | null, inside: boolean): HTMLElement | null {
  const doc = wrap.ownerDocument
  const root = wrap.closest<HTMLElement>(clsSel('root')) ?? doc.body
  const opens = (el: HTMLElement): boolean => el.dataset.sel === key || el.dataset.open === key
  const take = (el: HTMLElement | null): boolean => {
    if (!el || !el.isConnected || el.tabIndex < 0) return false
    // the inspector itself carries the folding mark during its swap: that one does not count
    const out = el.closest(OUT_SEL)
    if (out && out !== wrap) return false
    el.focus({ preventScroll: true })
    return doc.activeElement === el
  }
  if (opener && opens(opener) && take(opener)) return opener
  const named = (box: HTMLElement): HTMLElement | null => {
    for (const el of Array.from(box.querySelectorAll<HTMLElement>('[data-sel], [data-open]'))) if (opens(el) && take(el)) return el
    return null
  }
  const hit = (inside ? named(wrap) : null) ?? named(root)
  if (hit) return hit
  if (take(opener)) return opener
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(STOPS_SEL))) if (take(el)) return el
  return null
}

/** The key of what the inspector shows: the selection, or the default view. */
function inspectorKey(view: Pick<PaneView, 'inspector'>): string {
  return view.inspector.selection?.key ?? 'default'
}

export const Inspector = memo(function Inspector({ view }: { view: PaneView }) {
  const pane = usePane()
  const engine = useMotion()
  const insp = view.inspector
  const sel = insp.selection
  const key = inspectorKey(view)
  const wrap = useRef<HTMLDivElement>(null)
  const last = useRef<string | null>(null)
  // focus is inside the inspector (an element removed while focused fires no blur that would clear this)
  const held = useRef(false)
  // what held focus when the selection opened, and whether that was inside the inspector
  const opener = useRef<{ el: HTMLElement | null; inside: boolean }>({ el: null, inside: false })
  // the close button was pressed with the pointer: no focus is moved for it
  const pointer = useRef(false)
  // the inspector's width moves outside a commit when its scrollbar comes or goes: rows that wrap again glide,
  // name lines are fitted again first (width.ts; a swap in progress carries the folding mark and is left alone)
  useWidthSettle(wrap, engine, INSP_SEL, fitNames)
  // runs before the right column's settle (a child's layout effect precedes its ancestor's componentDidUpdate)
  useLayoutEffect(() => {
    const prev = last.current
    last.current = key
    const el = wrap.current
    const byPointer = pointer.current
    pointer.current = false
    if (prev === null || prev === key || !el) return
    el.classList.add(FOLDING)
    // focus (R3-1): one `activeElement` read per swap; the page is searched only when focus was lost here
    const doc = el.ownerDocument
    const active = doc.activeElement as HTMLElement | null
    const lost = active === null || active === doc.body
    const was = held.current
    if (prev === 'default') opener.current = { el: !lost && !el.contains(active) ? active : null, inside: lost && was }
    if (lost && was) {
      if (key !== 'default') el.querySelector<HTMLElement>(CLOSE_SEL)?.focus({ preventScroll: true })
      else if (!byPointer) focusAfterClose(el, prev, opener.current.el, opener.current.inside)
      held.current = el.contains(doc.activeElement)
    }
    if (key === 'default') opener.current = { el: null, inside: false }
  }, [key])
  useEffect(() => { wrap.current?.classList.remove(FOLDING) }, [key])
  const onFocus = (): void => { held.current = true }
  const onBlur = (e: FocusEvent<HTMLDivElement>): void => {
    const next = e.relatedTarget as Node | null
    if (next && wrap.current?.contains(next)) return
    // still on the page: the person moved focus away; a removed element keeps the mark for the swap's commit
    if ((e.target as Node).isConnected) held.current = false
  }
  return (
    <div ref={wrap} onFocus={onFocus} onBlur={onBlur}>
      {sel
        ? (
          <Fragment key={sel.key}>
            <div style={CLOSE_ROW}>
              <button type="button" className={cx('iconbtn sm')} data-act="closesel" aria-label={insp.close} onClick={e => { pointer.current = e.detail > 0; pane.setUi({ sel: null }) }}><Icon name="close" size={14} /></button>
            </div>
            <LayerBody view={view} selection={sel} inspector />
          </Fragment>
        )
        : <InspectorDefault key="default" flight={insp.flight} units={insp.units} recent={insp.recent} />}
    </div>
  )
})

interface Block { key: string; draw: (leaving: boolean, pkey: string) => ReactNode }

/*
 * Every keyed list here uses `useFreshPresence` (leaving.ts): a block or row wanted again while its old copy
 * still folds is a new element, as in the mockup's morph. Reviving the old "Tasks in flight" block would grow
 * it back with the row that just left inside it, measured into its height and then removed, so "Recent" and
 * its rows would snap up by that row when the block landed (A09 round 2 jump probe, 50 px). Heads and boxes
 * take the presence key as both `data-key` and `data-flip` (`I:w-tif~1` for a copy drawn again), so the
 * column's settle sees the copy as new (grows from 0), never as a full-height replacement of the old copy.
 * The rows inside a copy keep their own keys: the rows a copy arrives with are part of it (created in the
 * same settle, drawn inside its clip), a row added later grows by itself while the copy follows it, and the
 * old copy's rows are inside a folding block, which the settle leaves alone.
 */
const InspectorDefault = memo(function InspectorDefault({ flight, units, recent }: Pick<InspectorView, 'flight' | 'units' | 'recent'>) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const blocks: Block[] = []
  if (units) blocks.push(head('I:h-units', units.title, units.count), { key: 'I:w-bench', draw: (l, k) => <BenchBox bench={units} leaving={l} pkey={k} /> })
  else if (flight) blocks.push(head('I:h-tif', flight.title, flight.count), { key: 'I:w-tif', draw: (l, k) => <FlightBox rows={flight.rows} leaving={l} pkey={k} /> })
  blocks.push(head('I:h-recent', recent.title, null), { key: 'I:w-recent', draw: (l, k) => <RecentBox entries={recent.entries} empty={recent.empty} leaving={l} pkey={k} /> })
  const shown = useFreshPresence(blocks, b => b.key, box, engine)
  return <div ref={box}>{shown.map(e => <Fragment key={e.key}>{e.item.item.draw(e.leaving, e.key)}</Fragment>)}</div>
})

function head(key: string, title: string, count: string | null): Block {
  return {
    key,
    draw: (leaving, pkey) => (
      <h3 className={cx('h-sec', leaving && 'folding')} data-flip={pkey} data-key={pkey}><b>{title}</b>{count !== null && <span>{count}</span>}</h3>
    ),
  }
}

/** "Units in flight" in the bench's stable slots: A08d's rows with the inspector's motion keys `I:b:<slot>`, `I:b:more`. */
function BenchBox({ bench, leaving, pkey }: { bench: BenchView; leaving: boolean; pkey: string }) {
  return <div className={leaving ? cx('folding') : undefined} style={ROWS_BOX} data-flip={pkey} data-key={pkey}><BenchRows bench={bench} flip="I:b" /></div>
}

function FlightBox({ rows, leaving, pkey }: { rows: readonly PlanRowView[]; leaving: boolean; pkey: string }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const shown = useFreshPresence(rows, r => `I:t:${String(r.id)}`, box, engine)
  return (
    <div ref={box} className={leaving ? cx('folding') : undefined} style={ROWS_BOX} data-flip={pkey} data-key={pkey}>
      {shown.map(e => <PlanRow key={e.key} row={e.item.item} flip={e.item.flip} pkey={e.key} fold leaving={e.leaving} />)}
    </div>
  )
}

/** "Recent" (mockup recentHTML with keys): entries grow in at the top and fold out at the bottom. */
function RecentBox({ entries, empty, leaving, pkey = 'I:w-recent' }: { entries: readonly LogEntry[]; empty: string; leaving: boolean; pkey?: string }) {
  return (
    <div className={leaving ? cx('folding') : undefined} style={RECENT_BOX} data-flip={pkey} data-key={pkey}>
      <KeyedHistory entries={entries} empty={empty} prefix="I:e" />
    </div>
  )
}

interface HistItem { key: string; entry: LogEntry | null; text: string }

/**
 * A `.hist` list whose rows fold (mockup recentHTML(r, n, key)): the empty sentence is a row of its own,
 * captured in its item (a leaving row draws only from its captured item, never from current props). A line
 * that moves among the lines that stay (the model re-sorts a re-stamped line) is drawn new at its new place
 * with its own motion key (`I:e:<key>~1`, as `data-key` and `data-flip`), so it grows from 0 while its old
 * copy folds where it was (`useFreshPresence`), and no row ever jumps.
 */
export function KeyedHistory({ entries, empty, prefix }: { entries: readonly LogEntry[]; empty: string; prefix: string }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const items: HistItem[] = entries.length ? entries.map(e => ({ key: `${prefix}:${e.key}`, entry: e, text: '' })) : [{ key: `${prefix}:none`, entry: null, text: empty }]
  const shown = useFreshPresence(items, i => i.key, box, engine)
  return (
    <div ref={box} className={cx('hist')}>
      {shown.map(e => (e.item.item.entry
        ? <LogRow key={e.key} entry={e.item.item.entry} flip={e.item.flip} pkey={e.key} fold leaving={e.leaving} />
        : <div key={e.key} className={cx('none', e.leaving && 'folding')} data-flip={e.item.flip} data-key={e.key}>{e.item.item.text}</div>))}
    </div>
  )
}
