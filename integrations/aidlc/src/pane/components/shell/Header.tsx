/**
 * Header (FINAL-DESIGN 5.2; mockup headHTML, the full-screen `#r-head` and statsHTML). The header draws
 * no full-screen button: the host strip has the one toggle. Stale: title and meta at full ink, as the approved
 * mockup draws them (REVIEW-R2/R3 passed the stale state so; the review verdict wins over FINAL-DESIGN 5.2).
 */

import { memo } from 'react'
import { HEADER, type HeaderStat, type HeaderView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { Icon } from './Icon.js'
import { SettingsGear } from './RepoSettings.js'

/**
 * Docked (and the loading screens): title on one line with an ellipsis, then the meta line. `gear`: the
 * per-repo settings gear (MASTER-PLAN A.8b; not on the loading screens) sits on the title row only, at its
 * right edge, so the meta line keeps the whole width of `.tt` (requests/A04.md item 26: a gear beside the
 * whole block cut the stale "as of" time off the meta line; only the title, which may ellipsize, yields).
 * The gear comes after the meta line in the markup (title, meta, gear: the mockup's `.tt` children first).
 */
export const HeaderDocked = memo(function HeaderDocked({ header, gear = false }: { header: HeaderView; gear?: boolean }) {
  return (
    <div className={cx('tt')}>
      <h2 className={cx('title')} title={header.title}>{header.title}</h2>
      <p className={cx('meta ell')}>{header.meta}</p>
      {gear && <SettingsGear />}
    </div>
  )
})

/** Full screen, left of the band (inside `#r-head`): the 18/24 title and the meta line. */
export const HeaderFull = memo(function HeaderFull({ header }: { header: HeaderView }) {
  return (
    <>
      <h2 className={cx('title')} title={header.title}>{header.title}</h2>
      <p className={cx('meta')}>{header.meta}</p>
    </>
  )
})

function Stat({ stat, tok }: { stat: HeaderStat; tok?: boolean }) {
  return (
    <div className={cx('stat', tok && 'tok')} role={stat.aria !== null ? 'group' : undefined} aria-label={stat.aria ?? undefined}>
      <b>{stat.value}{stat.total !== null && <small>{stat.total}</small>}</b>
      <span>{stat.label}</span>
    </div>
  )
}

export interface StatsProps {
  header: HeaderView
  drawer: boolean
  onDrawer: () => void
}

/**
 * The three stats at the right of the full-screen band (figure over label) and the plan-column toggle,
 * a labelled control ("Plan" or "Campaign" with a list glyph) shown only from 860 to 1179 px (CSS).
 */
export const Stats = memo(function Stats({ header, drawer, onDrawer }: StatsProps) {
  const label = header.columnToggle ?? HEADER.columnToggle(drawer, header.column === HEADER.column(true))
  return (
    <>
      <Stat stat={header.stats.first} />
      <Stat stat={header.stats.agents} />
      <Stat stat={header.stats.tokens} tok />
      <button type="button" className={cx('btn ghost drawer-btn')} data-act="drawer" aria-label={label} aria-expanded={drawer} onClick={onDrawer}>
        <Icon name="plan" size={14} sw={1.9} />{header.column}
      </button>
    </>
  )
})
