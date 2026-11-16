/**
 * Parked units (FINAL-DESIGN 8.4; mockup parkedHTML): "Parked, bridged to the source build" with a
 * count; each row the unit, its bridge ("FFI stub") and the reason followed by what is needed ("Needs a
 * person or a stronger model."), which wraps to as many lines as it needs and never ends in an ellipsis.
 *
 * Rows are keyed by unit (`pk:<index>`, the mockup's motion key): a new parked unit grows in, one that
 * leaves the list folds out where it was. Docked it is the `rs-park` block (region `Parked`); in full
 * screen the plan column wraps `ParkedBody` in its own section (A08c, mockup `L:park`).
 *
 * Motion, docked: heading and rows sit in one keyed element `D:park` (no class, no style, so no pixel
 * changes at rest) that exists only while units are parked. When the first unit is parked `rs-park` is
 * only a container for the engine (a block whose tracked row changed is left alone), so without this
 * element the untracked heading would be drawn at full height in the frame of the commit and everything
 * below would jump by its height. With it the block is the one new element: it grows in from 0, clipped
 * and fading, with the heading and the row inside its clip. Later rows grow in by themselves; when the
 * last unit leaves, `rs-park` folds whole with its content kept until it has folded. The plan column
 * needs no such element: its section `L:park` enters whole.
 *
 * `inset` is the heading's and rows' distance from the section edge. Docked it is 16 (the pane edge, as
 * in the mockup). In the plan column the section bleeds only to the column's own 14 px padding
 * (`PARKED_PLAN_SECTION`) and passes `PARKED_PLAN_INSET`, so every row and the heading text sit where the
 * mockup draws them; the mockup's 16 px bleed made the column 2 px wider than its box and showed a
 * horizontal scrollbar (live L8 v1, `r-left` scrollWidth 279, clientWidth 277).
 */

import { memo, useMemo, useRef } from 'react'
import { CAMPAIGN, UNIT_STATE_TEXT } from '../../model/index.js'
import type { ParkedRowView, ParkedView } from '../../model/index.js'
import { HeightBlock, useMotion, usePresence } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import type { RegionProps } from '../shell/regions.js'
import { UnitName } from './UnitParts.js'

const keyOf = (r: ParkedRowView): string => `pk:${String(r.index)}`

/** Docked inset: the rows sit 16 px from the pane edge, the heading 24 px (`.cl-head`). */
const DOCK_INSET = 16
/** The plan column's padding (`.fs-left`, full.ts): the parked section bleeds to it and no further. */
export const PARKED_PLAN_INSET = 14
/** The plan column's parked section style: the bleed of `PARKED_PLAN_INSET` on both sides, 18 px below. */
export const PARKED_PLAN_SECTION = { margin: `0 -${String(PARKED_PLAN_INSET)}px 18px` } as const
const DOCK_ROWS = { padding: `0 ${String(DOCK_INSET)}px` } as const
/** Motion key of the element around the docked heading and rows: the one block that grows in when the first unit is parked. */
const DOCKED_PARKED_BLOCK_FLIP = 'D:park'

/** Pure: the heading's style (null keeps `.cl-head` as it is) and the rows' padding for an inset. */
export function parkedInsetStyles(inset: number): { head: { padding: string } | null; rows: { padding: string } } {
  if (inset === DOCK_INSET) return { head: null, rows: DOCK_ROWS }
  // `.cl-head` pads 24 px on a 16 px inset: the heading keeps its 8 px step in from the rows
  return { head: { padding: `16px ${String(inset + 8)}px 4px` }, rows: { padding: `0 ${String(inset)}px` } }
}

/** Heading and rows (mockup parkedHTML). */
export const ParkedBody = memo(function ParkedBody({ parked, inset = DOCK_INSET }: { parked: ParkedView; inset?: number }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const rows = usePresence(parked.rows, keyOf, box, engine)
  const st = useMemo(() => parkedInsetStyles(inset), [inset])
  return (
    <>
      <div className={cx('cl-head')} role="heading" aria-level={3} style={st.head ?? undefined}><span><b>{parked.title}</b></span><span>{parked.count}</span></div>
      <div ref={box} style={st.rows}>
        {rows.map(e => <ParkedRow key={e.key} k={e.key} row={e.item} leaving={e.leaving} />)}
      </div>
    </>
  )
})

const ParkedRow = memo(function ParkedRow({ k, row, leaving }: { k: string; row: ParkedRowView; leaving: boolean }) {
  const pane = usePane()
  const target = `unit:${String(row.index)}`
  return (
    <button type="button" className={cx('urow', leaving && 'folding')} data-key={k} data-flip={k} data-open={target} tabIndex={leaving ? -1 : undefined}
      aria-label={CAMPAIGN.unitRowAria(row.name, UNIT_STATE_TEXT.parked, row.bridge ? `${row.bridge}. ${row.reason}` : row.reason)}
      onClick={e => { e.preventDefault(); pane.open(target) }}>
      <span className={cx('u')}><UnitName segments={row.nameSegments} /></span>
      {row.bridge ? <span className={cx('ag')}>{row.bridge}</span> : null}
      <span className={cx('s wrap')}>{row.reason}</span>
    </button>
  )
})

/** Region `Parked` of the shell: the `rs-park` height block, its only child the keyed block `D:park` while units are parked. */
export function ParkedRegion({ view }: RegionProps) {
  return (
    <HeightBlock {...aid('rs-park')} data-flip="rs-park">
      {view.parked ? <div data-flip={DOCKED_PARKED_BLOCK_FLIP}><ParkedBody parked={view.parked} /></div> : null}
    </HeightBlock>
  )
}
