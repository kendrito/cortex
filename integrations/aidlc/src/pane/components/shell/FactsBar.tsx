/**
 * Facts bar (FINAL-DESIGN 5.7 r1; mockup fbarHTML): 36 px, pinned to the bottom of the docked pane,
 * outside the scroll: requirements and coverage (link to the Requirements layer, the coverage word in its
 * state colour), "Checked hh:mm" with a state dot, and "Activity" at the right. Under 400 px the
 * "Checked"/"Gate results" lead word is dropped. Hidden in the off, not-set-up and loading states.
 */

import { memo } from 'react'
import type { FactsBarView } from '../../model/index.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from './context.js'

export const FactsBar = memo(function FactsBar({ bar }: { bar: FactsBarView | null }) {
  const pane = usePane()
  if (!bar) return <div className={cx('fbar')} {...aid('r-fbar')} hidden />
  const f = bar.first
  let first
  if (f.link) {
    first = (
      <button type="button" className={cx('link')} data-open={f.link} onClick={() => { pane.open(f.link!) }}>
        {f.text}<span className={cx('kd', f.tone && `tone-${f.tone}`)} style={{ fontWeight: 500 }}>{f.strong}</span>
      </button>
    )
  } else if (f.tone === 'idle') first = <span className={cx('muted')}>{f.text}</span>
  else first = <span>{f.text}</span>
  return (
    <div className={cx('fbar')} {...aid('r-fbar')}>
      {first}
      <span className={cx('ck kd')}><i className={cx('dot', bar.check.dot)} /><span>{bar.check.lead !== '' && <span className={cx('ckw')}>{bar.check.lead}</span>}{bar.check.text}</span></span>
      <span className={cx('sp')} />
      <button type="button" className={cx('link')} data-open="log" onClick={() => { pane.open('log') }}>{bar.activity}</button>
    </div>
  )
})
