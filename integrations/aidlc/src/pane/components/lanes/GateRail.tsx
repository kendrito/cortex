/**
 * The 8-pill gate rail (FINAL-DESIGN 5.6; mockup railHTML): one pill per gate in lifecycle order, in the
 * gate-state vocabulary of 4.2, with the reserved label row (REQ ... AUD) that shows on hover, focus or
 * when the lane is expanded without changing the row height. Hidden from screen readers: the lane
 * header's name says how many gates passed and the status word says the rest.
 */

import { memo } from 'react'
import type { GateStatus } from '../../../contract/index.js'
import { GATES } from '../../model/index.js'
import { cx } from '../../styles/cls.js'

export interface GateRailProps {
  statuses: readonly GateStatus[]
  /** The label row under the pills (the lane tree has it; the plan column and inspector rows do not). */
  labels?: boolean
}

export const GateRail = memo(function GateRail({ statuses, labels = true }: GateRailProps) {
  return (
    <span className={cx('railw kd')} aria-hidden="true">
      <span className={cx('rail')}>{GATES.map(g => <i key={g.key} className={cx(statuses[g.index] ?? 'pending')} />)}</span>
      {labels && <span className={cx('raillb')}>{GATES.map(g => <span key={g.key}>{g.abbr}</span>)}</span>}
    </span>
  )
})
