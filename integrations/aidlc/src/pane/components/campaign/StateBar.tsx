/**
 * The segmented state bar and its legend (FINAL-DESIGN 8.1 item 3; mockup campaignHTML `bar`): a 6 px
 * bar of Integrated, Verified, In progress, Captured, Parked, Failed, Queued, each segment as wide as its
 * count (a zero segment stays in the bar with no width, so a change of width glides over 500 ms on the
 * same element), and a legend of the non-zero states with their counts.
 */

import { memo } from 'react'
import type { CampaignView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'

export interface StateBarProps {
  bar: CampaignView['bar']
  barAria: string
  legend: CampaignView['legend']
}

export const StateBar = memo(function StateBar({ bar, barAria, legend }: StateBarProps) {
  return (
    <>
      <div className={cx('segbar')} role="img" aria-label={barAria}>
        {bar.map(s => <i key={s.key} className={cx(s.cls)} style={{ flexGrow: s.count }} />)}
      </div>
      <div className={cx('legend')}>
        {legend.map(s => <span key={s.key}><i className={cx(s.cls)} />{s.label} {s.count}</span>)}
      </div>
    </>
  )
})
