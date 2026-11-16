/**
 * The pieces every unit list shares (FINAL-DESIGN 8.3; mockup unitHTML, unitTrack, unitRow, benchHole):
 * the unit name that wraps after "::" and "_" (never cut), the five-step check track (Captured,
 * Compiles, Equivalent, Reviewed, Integrated; labels CAP COM EQV REV INT on hover, focus and in the
 * unit view), a unit row and an empty bench slot that keeps a row's height.
 */

import { Fragment, memo } from 'react'
import type { StepStatus } from '../../../contract/index.js'
import { STEPS, stepStates, trackAria } from '../../model/index.js'
import type { UnitRowView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'

/** A unit name in the code face that may wrap after "::" and "_" (mockup unitHTML). */
export function UnitName({ segments }: { segments: readonly string[] }) {
  return <>{segments.map((s, i) => <Fragment key={i}>{i > 0 && <wbr />}{s}</Fragment>)}</>
}

export interface UnitTrackProps {
  steps: readonly StepStatus[]
  aria: string
  /** The unit view's track: larger dots, labels always shown. */
  big?: boolean
}

/** The five-step check track (mockup unitTrack); a pending step has no state class, as in the mockup. */
export const UnitTrack = memo(function UnitTrack({ steps, aria, big = false }: UnitTrackProps) {
  return (
    <span className={cx('ut', big && 'big lab')} role={big ? "img" : undefined} aria-label={big ? aria : undefined}>
      <span className={cx('dots')}>{steps.map((s, i) => <i key={i} className={s === 'pending' ? undefined : cx(s)} />)}</span>
      <span className={cx('lbs')} aria-hidden="true">{STEPS.map(s => <span key={s[0]}>{s[0]}</span>)}</span>
    </span>
  )
})

export interface UnitRowProps {
  row: UnitRowView
  /** Motion key of the row's slot (inspector "I:b:0", docked bench "D:b:0"): its height change animates when the sentence wraps. */
  flip?: string | undefined
}

/**
 * One unit: name, track, step sentence and the agent (mockup unitRow). Opens the unit view. The sentence
 * wraps to a second line when it and the role name do not fit (never cut; a one-line row is unchanged).
 */
export const UnitRow = memo(function UnitRow({ row, flip }: UnitRowProps) {
  const pane = usePane()
  const target = `unit:${String(row.index)}`
  return (
    <button type="button" className={cx('urow')} data-open={target} data-flip={flip} aria-label={row.aria} onClick={e => { e.preventDefault(); pane.open(target) }}>
      <span className={cx('u')}><UnitName segments={row.nameSegments} /></span>
      <UnitTrack steps={row.steps} aria={row.trackAria} />
      <span className={cx('s wrap', row.bad && 'bad')}>{row.sentence}{row.agent && <span className={cx('muted')}>, {row.agent}</span>}</span>
    </button>
  )
})

const HOLE_STEPS = stepStates('queued')
const HOLE_ARIA = trackAria(HOLE_STEPS)

/** An empty bench slot: invisible, the height of a unit row, so the rows below never move up (mockup benchHole). */
export const BenchHole = memo(function BenchHole({ flip }: { flip?: string | undefined }) {
  return (
    <div className={cx('urow')} aria-hidden="true" style={{ visibility: 'hidden' }} data-flip={flip}>
      <span className={cx('u')}>unit</span>
      <UnitTrack steps={HOLE_STEPS} aria={HOLE_ARIA} />
      <span className={cx('s')}>step</span>
    </div>
  )
})
