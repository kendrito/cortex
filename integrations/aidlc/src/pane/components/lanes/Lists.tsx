/**
 * The sections after the lanes in flight (FINAL-DESIGN 5.6, 8.2; mockup restLists and renderRest):
 *
 * - "Up next" with a count and, when known, the next milestone ("Wave 2, due Nov 20"); one line per
 *   pending task (16 px ring, number, title, "after 42, 45" at the right), or per module still to go
 *   (ring and percent).
 * - "Complete" with a count; up to three lines (16 px ring, number, title, short commit), more behind
 *   "Show all 12" / "Show fewer".
 *
 * Lines are lane headers in compact form and expand the same way (one lane open in the whole pane). The
 * heads are height blocks (an emptied head folds); the lines are keyed rows under one key per section, so
 * a task that moves from "Up next" into flight folds out here and grows in up there.
 *
 * Each head's title and count are a level 3 heading (FINAL-DESIGN 13, defect P6-15), like the plan
 * column's heads; the "Show all n" toggle stays outside the heading, so it is not read as part of it.
 */

import { memo, useRef } from 'react'
import type { LaneView, ListHead } from '../../model/index.js'
import { HeightBlock, useMotion, usePresence } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import type { RegionProps } from '../shell/regions.js'
import { Lane } from './Lane.js'

/** The shell's `Lists` region (requests/A08b.md item 1): "Up next", then "Complete". */
export function Lists({ view }: RegionProps) {
  return (
    <>
      <UpNext head={view.upNext.head} rows={view.upNext.rows} />
      <Complete head={view.complete.head} rows={view.complete.rows} />
    </>
  )
}

export interface ListProps { head: ListHead | null; rows: readonly LaneView[] }

export const UpNext = memo(function UpNext({ head, rows }: ListProps) {
  return (
    <>
      <HeightBlock {...aid('rs-next')} data-flip="rs-next">
        {head ? (
          <div className={cx('cl-head')}>
            <span role="heading" aria-level={3}><b>{head.title}</b> {head.count}</span>
            <span>{head.right ?? ''}</span>
          </div>
        ) : null}
      </HeightBlock>
      <LaneList id="rs-nextl" rows={rows} />
    </>
  )
})

export const Complete = memo(function Complete({ head, rows }: ListProps) {
  const pane = usePane()
  return (
    <>
      <HeightBlock {...aid('rs-done')} data-flip="rs-done">
        {head ? (
          <div className={cx('cl-head')}>
            <span role="heading" aria-level={3}><b>{head.title}</b> {head.count}</span>
            {head.toggle && (
              <button type="button" className={cx('link')} data-act="allcomplete" style={{ fontSize: 12 }} onClick={() => { pane.setUi(u => ({ completeAll: !u.completeAll })) }}>
                {head.toggle}
              </button>
            )}
          </div>
        ) : null}
      </HeightBlock>
      <LaneList id="rs-donel" rows={rows} />
    </>
  )
})

/** One keyed list of compact lane lines (mockup `.cl-list` with syncKeyed and foldOut). */
const LaneList = memo(function LaneList({ id, rows }: { id: string; rows: readonly LaneView[] }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const entries = usePresence(rows, l => l.key, box, engine)
  return (
    <div className={cx('cl-list')} {...aid(id)} ref={box}>
      {entries.map(e => <Lane key={e.key} lane={e.item} leaving={e.leaving} />)}
    </div>
  )
})
