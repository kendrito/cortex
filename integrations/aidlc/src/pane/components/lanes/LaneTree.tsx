/**
 * The lane tree (FINAL-DESIGN 5.6, 8.2; mockup renderLanes): the orchestrator row, the trunk with one
 * lane per station in flight (the staff lane first, then tasks or modules in plan order), and the
 * sentence for the time before planning. Drawn inside the shell's `#r-lanes` region in the docked
 * layout and in full screen under 560 px.
 *
 * Lanes are keyed (one key per section); a lane that arrives grows in once, a lane that leaves folds out
 * where it is (motion presence), and nothing below it jumps (11.10). The tree reads only its own slices
 * of the view (`orch`, `lanes`, `laneEmpty`), so an update elsewhere in the pane re-renders nothing here.
 *
 * The tree opens with a visually hidden level 3 heading "Tasks" (FINAL-DESIGN 13: "Headings: Plan,
 * Requirements, Tasks, Team, Campaign"; defect P6-15), so heading navigation reaches the lanes; "Up next"
 * and "Complete" are headings of the same level (Lists.tsx). Hidden, so nothing in the drawn pane moves.
 *
 * After every render of the region, while layout motion is in flight, the column's lane headers and agent
 * rows are watched for a height that changes with no render (reflow.ts), so a header that gains or loses
 * a line when the scrollbar comes or goes glides instead of moving its rows by a line in one frame. Lanes
 * that fold out are not watched: they keep their painted width instead (Lane.tsx).
 */

import { memo, useEffect, useRef, type RefObject } from 'react'
import { LANES, type LaneView, type OrchView } from '../../model/index.js'
import { HeightBlock, Swap, useMotion, usePresence } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Icon } from '../shell/Icon.js'
import type { RegionProps } from '../shell/regions.js'
import { Lane } from './Lane.js'
import { watchReflow } from './reflow.js'

/** The shell's `Lanes` region (requests/A08b.md item 1). */
export function LaneTree({ view }: RegionProps) {
  const engine = useMotion()
  const anchor = useRef<HTMLHeadingElement>(null)
  // after the column has settled this render: one property read when nothing moves (reflow.ts)
  useEffect(() => { watchReflow(engine, anchor.current) })
  return <LaneTreeBody orch={view.orch} lanes={view.lanes} empty={view.laneEmpty} anchor={anchor} />
}

interface LaneTreeBodyProps {
  orch: OrchView
  lanes: readonly LaneView[]
  empty: string | null
  /** Receives the tree's first element (the region finds its column from it). */
  anchor?: RefObject<HTMLHeadingElement>
}

const LaneTreeBody = memo(function LaneTreeBody({ orch, lanes, empty, anchor }: LaneTreeBodyProps) {
  return (
    <>
      <h3 className={cx('sr')} {...aid('lane-h3')} ref={anchor}>{LANES.heading}</h3>
      <OrchRow orch={orch} />
      <LaneBox lanes={lanes} />
      <HeightBlock {...aid('lane-emptyw')} data-flip="empty">
        {empty ? <p className={cx('empty-line')} style={{ margin: 0 }}>{empty}</p> : null}
      </HeightBlock>
    </>
  )
})

const ORB: Readonly<Record<OrchView['status'], string>> = { running: 's-running', waiting: 's-waiting', done: 's-done', paused: 's-paused' }

/**
 * The orchestrator row (5.6): 36 px disc with the orchestrator glyph and its status ring (4.4), the name
 * and one line of activity. Opens the orchestrator's Agent layer.
 */
export const OrchRow = memo(function OrchRow({ orch }: { orch: OrchView }) {
  const pane = usePane()
  return (
    <button type="button" className={cx('orchrow')} {...aid('lane-orch')} data-open="orch" aria-label={orch.aria} onClick={() => { pane.open('orch') }}>
      <span className={cx('orb', ORB[orch.status])}><Icon name="orch" size={17} sw={1.6} /></span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className={cx('who')} style={{ display: 'block' }}>{LANES.orchestrator}</span>
        <span className={cx('act')}><Swap text={orch.activity} /></span>
      </span>
    </button>
  )
})

/** The trunk: lanes in flight, keyed, with fold-out of the lanes that leave (mockup syncKeyed + foldOut). */
const LaneBox = memo(function LaneBox({ lanes }: { lanes: readonly LaneView[] }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const rows = usePresence(lanes, l => l.key, box, engine)
  return (
    <div className={cx('lanebox')} {...aid('lanebox')} role="group" ref={box}>
      {rows.map(e => <Lane key={e.key} lane={e.item} leaving={e.leaving} />)}
    </div>
  )
})
