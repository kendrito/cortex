/**
 * "On the bench" (FINAL-DESIGN 8.3; mockup benchHTML, renderRest `#rs-bench`, inspectorDefault): up to
 * five active units in stable slots chosen round-robin across stages (the model keeps the slot table).
 * A freed slot keeps a row's height until the next unit takes it, so rows never shuffle and nothing
 * below moves up; when more units are in flight than rows, "+26 more in flight" opens the full list.
 *
 * Docked it is the `rs-bench` block after the lanes (region `Bench`), titled "On the bench" with
 * "9 in flight". In full screen the inspector's default view lists the same rows under "Units in flight"
 * (A08c composes `BenchRows` with the motion keys `I:b:<slot>` and `I:b:more`).
 *
 * Motion, docked (three kinds of key, none of them changes a pixel at rest):
 * - `D:bench` is one element around the heading and the rows that exists only while the bench is shown.
 *   When the bench first appears it is the one new block: it grows in from 0, clipped and fading, with
 *   the heading and the rows drawn inside its clip (the mockup's picture). `rs-bench` itself is only a
 *   container then (the engine leaves a block alone whose tracked rows changed), so without this element
 *   the untracked heading would be drawn at full height in the frame of the commit.
 * - `D:b:<slot>`: a step sentence wraps to a second line when it and the role name do not fit, so a slot
 *   can change height by a line. The keyed row glides to its new height and the blocks around it follow;
 *   the rows below never jump. A hole keeps the key of the row it replaced, so the engine sees a
 *   replacement, not a new row.
 * - `D:b:more`: the link grows in as a new row. When it leaves it stays drawn, folding out where it was
 *   (no tab stop meanwhile), so its space closes on the column's budget even when a slot changes in the
 *   same update; the containers cannot close it for it then.
 * Emptying the bench still folds `rs-bench` whole, with its content kept until it has folded.
 */

import { memo, useRef } from 'react'
import type { BenchView } from '../../model/index.js'
import { aid, cx } from '../../styles/cls.js'
import { HeightBlock, useMotion, usePresence } from '../../motion/react.js'
import { usePane } from '../shell/context.js'
import type { RegionProps } from '../shell/regions.js'
import { BenchHole, UnitRow } from './UnitParts.js'

export interface BenchRowsProps {
  bench: BenchView
  /**
   * Motion key prefix of the slots (mockup benchHTML `pre`): "I:b" in the inspector, "D:b" docked
   * (`DOCKED_BENCH_FLIP`). None draws bare rows the engine does not track.
   * `prefix` is the same prop under the name A08c's inspector passes.
   */
  flip?: string | undefined
  prefix?: string | undefined
}

const keyOf = (pre: string | undefined, s: string): string | undefined => (pre ? `${pre}:${s}` : undefined)

/** The text of the "more in flight" link, or null when every unit in flight has a slot. */
function moreOf(bench: BenchView): string | null {
  const shown = bench.slots.reduce((n, s) => n + (s ? 1 : 0), 0)
  return bench.more && bench.inFlight > shown ? bench.more : null
}

/** The slots (mockup benchHTML), keyed by position: a slot is stable. */
const BenchSlots = memo(function BenchSlots({ bench, pre }: { bench: BenchView; pre: string | undefined }) {
  return <>{bench.slots.map((row, i) => (row ? <UnitRow key={i} row={row} flip={keyOf(pre, String(i))} /> : <BenchHole key={i} flip={keyOf(pre, String(i))} />))}</>
})

interface MoreLinkProps {
  text: string
  flip: string | undefined
  /** Docked only: the presence key (`data-key`), by which the link is found when it folds out. */
  presence?: string | undefined
  leaving?: boolean | undefined
}

/** "+26 more in flight": opens the full list. While it folds out it is no tab stop. */
const MoreLink = memo(function MoreLink({ text, flip, presence, leaving }: MoreLinkProps) {
  const pane = usePane()
  return (
    <button type="button" className={cx('more-fl', leaving && 'folding')} data-open="inflight" data-flip={flip} data-key={presence} tabIndex={leaving ? -1 : undefined}
      onClick={e => { e.preventDefault(); pane.open('inflight') }}>{text}</button>
  )
})

/** The slots and the "more in flight" link (mockup benchHTML), as the inspector and bare callers draw them. */
export const BenchRows = memo(function BenchRows({ bench, flip, prefix }: BenchRowsProps) {
  const pre = flip ?? prefix
  const more = moreOf(bench)
  return (
    <>
      <BenchSlots bench={bench} pre={pre} />
      {more !== null && <MoreLink text={more} flip={keyOf(pre, 'more')} />}
    </>
  )
})

/** Motion key prefix of the docked slots: `D:b:0`..`D:b:4` and `D:b:more`, unique in the docked column. */
export const DOCKED_BENCH_FLIP = 'D:b'
/** Motion key of the element around the docked heading and rows: the one block that grows in when the bench appears. */
export const DOCKED_BENCH_BLOCK_FLIP = 'D:bench'

const DOCKED_MORE_KEY = `${DOCKED_BENCH_FLIP}:more`
const moreKey = (): string => DOCKED_MORE_KEY
const NO_LINK: readonly string[] = []
const DOCK_ROWS = { padding: '0 16px' } as const

/**
 * The docked bench block: one keyed element (no padding or margin of its own) holding the heading with
 * the count and the rows, each keyed for motion; the link folds out by itself when it leaves.
 */
const BenchBlock = memo(function BenchBlock({ bench }: { bench: BenchView }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const more = moreOf(bench)
  // none or one entry; a link that left stays in the list, marked leaving, until it has folded out
  const links = usePresence(more === null ? NO_LINK : [more], moreKey, box, engine)
  return (
    <div data-flip={DOCKED_BENCH_BLOCK_FLIP}>
      <div className={cx('cl-head')} role="heading" aria-level={3}><span><b>{bench.title}</b></span><span>{bench.count}</span></div>
      <div ref={box} style={DOCK_ROWS}>
        <BenchSlots bench={bench} pre={DOCKED_BENCH_FLIP} />
        {links.map(e => <MoreLink key={e.key} text={e.item} flip={e.key} presence={e.key} leaving={e.leaving} />)}
      </div>
    </div>
  )
})

/** Region `Bench` of the shell: the `rs-bench` height block (it folds out whole when emptied and follows what moves inside it). */
export function BenchRegion({ view }: RegionProps) {
  return (
    <HeightBlock {...aid('rs-bench')} data-flip="rs-bench">
      {view.bench ? <BenchBlock bench={view.bench} /> : null}
    </HeightBlock>
  )
}
