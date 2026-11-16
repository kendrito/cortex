/**
 * Rows shared by the plan column, the inspector and the layers content (mockup leftHTML rows, recentHTML).
 * The campaign's unit rows, tracks and bench slots are A08d's (campaign/UnitParts.tsx, Bench.tsx). Each
 * row is memoised on its own view slice (D.1). Rows that live in a motion column carry the mockup's
 * `data-flip` key; rows that fold out when they leave also carry `data-fold` and a `data-key` for the
 * presence helper, and draw the `folding` class while they leave. In a `useFreshPresence` list both keys
 * are the presence key (the base key, or a new generation `base~1` while an old copy still folds), so a
 * copy drawn again is new to the column's settle and grows in (leaving.ts `Fresh`).
 */

import { memo } from 'react'
import type { LogEntry, PlanRowView, RequirementRowView, Tone } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { GateRail } from '../lanes/GateRail.js'

/** A tone as a status dot class (the dot has no `ink2`: that word draws a neutral dot). */
export function dotTone(t: Tone): 'ok' | 'run' | 'bad' | 'wait' | 'idle' {
  return t === 'ink2' ? 'idle' : t
}

export interface KeyedProps {
  /** `data-flip`: the row's key in its motion column (absent outside one). */
  flip?: string
  /** The row folds out when it leaves (presence): `data-key` and `data-fold`. */
  fold?: boolean
  /** The presence key (`data-key`) when it is not `flip` (in a `useFreshPresence` list it is the same string as `flip`). */
  pkey?: string
  leaving?: boolean
}

export interface PlanRowProps extends KeyedProps {
  row: PlanRowView
  /** The plan column marks the selected task and names the row; the inspector lists do not (mockup). */
  planColumn?: boolean
}

/**
 * A task row (mockup `.prow`): number and title (two lines at most), then the rail without labels and the
 * status word, which wraps and never truncates. Selects the task's station.
 */
export const PlanRow = memo(function PlanRow({ row, planColumn = false, flip, fold = false, pkey, leaving = false }: PlanRowProps) {
  const pane = usePane()
  const target = `task:${String(row.id)}`
  return (
    <button
      type="button"
      className={cx('prow', planColumn && row.selected && 'sel', leaving && 'folding')}
      data-open={target}
      data-flip={flip}
      data-key={fold ? (pkey ?? flip) : undefined}
      data-fold={fold ? '' : undefined}
      aria-label={planColumn ? row.aria : undefined}
      tabIndex={leaving ? -1 : undefined}
      onClick={() => { pane.open(target) }}
    >
      <span className={cx('l1')}><span className={cx('n')}>{row.id}</span><span className={cx('t')}>{row.title}</span></span>
      <span className={cx('l2')}><GateRail statuses={row.rail} labels={false} /><span className={cx('st', `tone-${row.tone}`)}>{row.word}</span></span>
    </button>
  )
})

const REQ_COLUMNS = { gridTemplateColumns: '56px minmax(0,1fr)' } as const
const CV_BLOCK = { display: 'block', marginTop: 1 } as const

/**
 * A requirement row. In the plan column (mockup leftHTML) the coverage word sits under the title; in the
 * Requirements view (mockup detailHTML 'reqs') it sits at the right.
 */
export const ReqRow = memo(function ReqRow({ row, planColumn = false, flip, fold = false, pkey, leaving = false }: KeyedProps & { row: RequirementRowView; planColumn?: boolean }) {
  const pane = usePane()
  const target = `req:${row.id}`
  const open = (): void => { pane.open(target) }
  if (planColumn) {
    return (
      <button type="button" className={cx('reqrow', leaving && 'folding')} data-open={target} data-flip={flip} data-key={fold ? (pkey ?? flip) : undefined} data-fold={fold ? '' : undefined} style={REQ_COLUMNS} tabIndex={leaving ? -1 : undefined} onClick={open}>
        <span className={cx('id')}>{row.id}</span>
        <span>{row.title}<span className={cx('cv', row.covered, 'kd')} style={CV_BLOCK}>{row.word}</span></span>
      </button>
    )
  }
  return (
    <button type="button" className={cx('reqrow')} data-open={target} onClick={open}>
      <span className={cx('id')}>{row.id}</span><span>{row.title}</span><span className={cx('cv', row.covered, 'kd')}>{row.word}</span>
    </button>
  )
})

/** One activity entry (mockup recentHTML row): clock time, then the sentence. */
export const LogRow = memo(function LogRow({ entry, flip, fold = false, pkey, leaving = false }: KeyedProps & { entry: LogEntry }) {
  return (
    <div className={leaving ? cx('folding') : undefined} data-flip={flip} data-key={fold ? (pkey ?? flip) : undefined} data-fold={fold ? '' : undefined}>
      <span>{entry.time}</span>{entry.text}
    </div>
  )
})
