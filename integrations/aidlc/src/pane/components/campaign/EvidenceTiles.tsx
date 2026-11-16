/**
 * The four evidence tiles (FINAL-DESIGN 8.1 item 5; mockup evidenceHTML): Equivalence, Unsafe budget
 * (with its segmented meter, drawn only when the model gives a meter size; the detail in bad text when
 * the limit is broken), Source coverage and the target's linter. Two by two docked, one column in
 * the plan column (the sheet's `.fs-left .evid` rule).
 */

import { memo } from 'react'
import type { CampaignView } from '../../model/index.js'
import { CAMPAIGN } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { budgetCells } from './facts.js'

export const EvidenceTiles = memo(function EvidenceTiles({ evidence }: { evidence: NonNullable<CampaignView['evidence']> }) {
  const { equivalence: eq, unsafe, coverage, lint } = evidence
  return (
    <div className={cx('evid')}>
      <div className={cx('ev')}>
        <div className={cx('k')}>{CAMPAIGN.evidence.equivalence}</div>
        <div className={cx('v')}>{eq.value}{eq.label ? <> <small>{eq.label}</small></> : null}</div>
        <div className={cx('d', eq.bad && 'tone-bad')}>{eq.detail}</div>
      </div>
      <div className={cx('ev')}>
        <div className={cx('k')}>{CAMPAIGN.evidence.unsafe}</div>
        <div className={cx('v')}>{unsafe.value} <small>{unsafe.label}</small></div>
        {unsafe.budget > 0 ? <UnsafeMeter budget={unsafe.budget} used={unsafe.used} /> : null}
        <div className={cx('d', unsafe.bad && 'tone-bad')}>{unsafe.detail}</div>
      </div>
      <div className={cx('ev')}>
        <div className={cx('k')}>{CAMPAIGN.evidence.coverage}</div>
        <div className={cx('v')}>{coverage.value}</div>
        <div className={cx('d')}>{coverage.detail}</div>
      </div>
      <div className={cx('ev')}>
        <div className={cx('k')}>{lint.title}</div>
        <div className={cx('v')}>{lint.value} <small>{lint.label}</small></div>
        <div className={cx('d')}>{lint.detail}</div>
      </div>
    </div>
  )
})

/** One segment per block of the unsafe budget, used ones in `wait-fill`. */
const UnsafeMeter = memo(function UnsafeMeter({ budget, used }: { budget: number; used: number }) {
  return <div className={cx('budget')}>{budgetCells(budget, used).map((on, i) => <i key={i} className={on ? cx('on') : undefined} />)}</div>
})
