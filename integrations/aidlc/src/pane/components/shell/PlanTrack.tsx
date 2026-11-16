/**
 * Plan track (FINAL-DESIGN 5.3; mockup phaseTrack): an equal grid, one pip per phase centred in its
 * column, the connector into it, and the label and gate id centred under it. Docked and narrow: only the
 * current label shows; the others are in the tooltip and the accessible name. Full screen: the `wide`
 * form, every label and gate id from 1180 px (the container query hides them below). A gate phase behind the
 * current one with no result (`unknown`) carries the FINAL-DESIGN 4.2 unknown mark (requests/A03.md item 24).
 */

import { memo } from 'react'
import { PIP_WORD, SHELL, type TrackView } from '../../model/index.js'
import { cssVars, cx } from '../../styles/cls.js'

export interface PlanTrackProps {
  track: TrackView
  /** Full screen: the `wide` form (mockup phaseTrack(r, true)); pips are not tab stops there. */
  full: boolean
  /** Whole-pane state screens: every pip hollow, the list named by this label ("Lifecycle phases, not started"). */
  label?: string
  className?: string
}

export const PlanTrack = memo(function PlanTrack({ track, full, label, className }: PlanTrackProps) {
  const off = label !== undefined
  return (
    <ol className={cx('track', full && !off && 'wide', track.dim && 'dim', !off && 'kd', className)} style={cssVars({ n: track.pips.length })} aria-label={label ?? SHELL.trackLabel}>
      {track.pips.map(p => off
        ? <li key={p.key} className={cx('ph', p.human && 'human')} aria-label={`${p.full}: ${PIP_WORD.pending}`}><span className={cx('pipw')}><span className={cx('pip')} /></span></li>
        : (
          <li
            key={p.key}
            className={cx('ph', p.state, p.unknown && 'unknown', p.human && 'human', p.isNow && 'now', p.connector && 'c-ok')}
            aria-current={p.isNow ? 'step' : undefined}
            aria-label={p.aria}
            title={p.title}
            tabIndex={full ? -1 : 0}
          >
            <span className={cx('pipw')}><span className={cx('pip')} /></span>
            <span className={cx('lb')}>{p.name}</span>
            <span className={cx('gid')}>{p.label}</span>
          </li>
        ))}
    </ol>
  )
})
