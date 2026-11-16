/**
 * The map legend (FINAL-DESIGN 5.11; mockup `#r-legend`): one quiet line at the bottom-left of the map
 * area: Working, Passed, Needs you or warned, Failed, what the rings show, and while the kit is down
 * "Gate results as of 14:13" (9.3). Hidden from screen readers (the nodes name their own states).
 */

import { memo } from 'react'
import type { MapView } from '../../model/index.js'
import { aid, cx } from '../../styles/cls.js'
import { dotTone } from './parts.js'

/** The legend (5.11): one quiet line at the bottom-left of the map area; "Gate results as of 14:13" while the kit is down. */
export const Legend = memo(function Legend({ legend }: { legend: MapView['legend'] }) {
  return (
    <div className={cx('maptools')} {...aid('r-legend')} aria-hidden="true" style={{ maxWidth: legend.maxWidth }}>
      {legend.items.map(it => <span key={it.text}><i className={cx('dot', dotTone(it.tone))} />{it.text}</span>)}
      <span>{legend.rings}</span>
      {legend.asOf && <span className={cx('tone-bad')}>{legend.asOf}</span>}
    </div>
  )
})
