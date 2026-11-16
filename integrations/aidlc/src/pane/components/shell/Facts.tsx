/**
 * Facts footer (FINAL-DESIGN 5.7; mockup factsHTML): one R16 surface-2 block at the end of the docked
 * scroll. Rows of label and value; values that do not exist yet are words, never zeros. A link label
 * opens its layer (Requirements, Activity); "Stop campaign" appears after the design approval.
 */

import { memo } from 'react'
import type { FactsView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from './context.js'

/** A value that is kit-derived and desaturates while the kit is down (mockup `kd`): coverage and the last check. */
const kitDerived = (key: string, link: string | null): boolean => (key === 'reqs' && link !== null) || key === 'check'

export const Facts = memo(function Facts({ facts }: { facts: FactsView }) {
  const pane = usePane()
  return (
    <div className={cx('ffacts')}>
      {facts.rows.map(r => (
        <FactRowCells key={r.key} label={r.label} value={r.value} link={r.link} kd={kitDerived(r.key, r.link)} onOpen={r.link ? () => { pane.open(r.link!) } : null} />
      ))}
      {facts.stopCampaign && (
        <>
          <span />
          <span className={cx('v')}><button type="button" className={cx('link')} data-act="stopask2" onClick={() => { pane.act('stopask2') }}>{facts.stopCampaign}</button></span>
        </>
      )}
    </div>
  )
})

function FactRowCells({ label, value, link, kd, onOpen }: { label: string; value: string; link: string | null; kd: boolean; onOpen: (() => void) | null }) {
  return (
    <>
      {onOpen ? <button type="button" className={cx('link')} data-open={link ?? undefined} onClick={onOpen}>{label}</button> : <span>{label}</span>}
      <span className={cx('v', kd && 'kd')}>{value}</span>
    </>
  )
}
