/**
 * Agent rows (FINAL-DESIGN 4.4, 5.6 "Agent rows"; mockup renderAgentRows, whoHTML, agentListHTML).
 *
 * - `AgentRow` (lane): 26 px agent node with the role glyph and its state ring, the name line (role name
 *   and "attempt 2" never truncate; "from Test author" is whole or becomes the 12 px handoff glyph, see
 *   `motion/fit.ts fitNames`), and the second line with the activity (one line, ellipsis, `bad-text` when
 *   failed; it rises in when it changes) and the elapsed time. A finished or failed row dims (`linger`).
 *   The row is a button that opens the Agent layer.
 * - `AgentRow` with `variant="list"` (the inspector's "Agents on this task"): the same node and name line,
 *   the activity as plain text, no elapsed time.
 * - `MoreRow`: "+3 more agents", opens the Activity layer.
 *
 * Rows are memoised on their own view slice, so an activity-only update re-renders only that row (D.1).
 */

import { memo, useLayoutEffect, useRef } from 'react'
import { LANES, type AgentRowView } from '../../model/index.js'
import { nameFits, SHORT } from '../../motion/fit.js'
import { Swap } from '../../motion/react.js'
import { clsSel, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Icon } from '../shell/Icon.js'
import { useFocusRescue } from './focus.js'

/**
 * A failed agent's activity is status text, so it takes the text form of bad (`bad-text`, AA on every surface
 * the row sits on, hover included), never the `bad` fill (about 4.1:1 on the hover surface in the light app).
 */
const BAD = { color: 'var(--aidlc-bad-text)' } as const

/** The agent's node: a 26 px disc with the role glyph and the state ring of 4.4 (mockup `anode`). */
export const AgentNode = memo(function AgentNode({ status, glyph }: Pick<AgentRowView, 'status' | 'glyph'>) {
  return <span className={cx('anode', `s-${status}`)}><Icon name={glyph} size={13} sw={1.8} /></span>
})

/**
 * Fits one name line (mockup fitNames for one `.nm`): "from X" whole, or the glyph when it does not fit on
 * the first line. Reads layout only when the line has a "from" part; writes the class only when it changes.
 */
function fitNameLine(el: HTMLElement | null): void {
  if (!el) return
  const f = el.querySelector<HTMLElement>(clsSel('from'))
  const rn = el.firstElementChild as HTMLElement | null
  if (!f || !rn) { if (el.classList.contains(SHORT)) el.classList.remove(SHORT); return }
  if (el.classList.contains(SHORT)) el.classList.remove(SHORT)
  if (!nameFits({ fromTop: f.offsetTop, roleTop: rn.offsetTop, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })) el.classList.add(SHORT)
}

/**
 * The name line (mockup whoHTML): role, "attempt N" in `ink-3`, and the handoff tag for two snapshot
 * revisions: "from X" in `run`, or its glyph whose tooltip and accessible name carry the whole text.
 *
 * The line fits itself in a layout effect whenever its own text changes. Layout effects of a subtree run
 * before its column's `componentDidUpdate`, so the column's settle measures the row at its fitted height,
 * as the mockup does (`fitNames` before `settleLayout`). Fitted after the settle instead, a line whose
 * "from X" wraps (attempt 2 "from Failure classifier" in a narrow pane) made the settle glide the row to
 * two lines, and the row fell back to one line in a single frame when that motion landed: every row under
 * it jumped by one line (A09-p2 jump probe, task 43 retry). The pane's own `fitNames` after each settle
 * stays for width changes.
 */
export const NameLine = memo(function NameLine({ name, attempt, from, fromLabel }: Pick<AgentRowView, 'name' | 'attempt' | 'from' | 'fromLabel'>) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => { fitNameLine(ref.current) }, [name, attempt, from])
  return (
    <span className={cx('who nm')} ref={ref}>
      <span className={cx('rn')}>{name}</span>
      {attempt != null && <em>{LANES.attempt(attempt)}</em>}
      {from && (
        <>
          <span className={cx('from')}>{from}</span>
          <span className={cx('hg')} title={fromLabel ?? from} role="img" aria-label={fromLabel ?? from}><Icon name="handoff" size={12} sw={2} /></span>
        </>
      )}
    </span>
  )
})

export interface AgentRowProps {
  row: AgentRowView
  /** 'lane' (default): the lane tree row with elapsed time; 'list': the inspector's agent list. */
  variant?: 'lane' | 'list'
  /** The row is folding out (presence): pointer events off until it has left. */
  leaving?: boolean
}

export const AgentRow = memo(function AgentRow({ row, variant = 'lane', leaving = false }: AgentRowProps) {
  const pane = usePane()
  // a focused lane row that folds out hands focus to the next row, the one before, or its lane header
  const ref = useRef<HTMLButtonElement>(null)
  useFocusRescue(ref, leaving, 'row', variant === 'lane')
  const target = `agent:${row.id}`
  const onClick = (): void => { pane.open(target) }
  if (variant === 'list') {
    return (
      <button type="button" className={cx('arow', `s-${row.status}`)} data-open={target} aria-label={row.aria} onClick={onClick}>
        <AgentNode status={row.status} glyph={row.glyph} />
        <span className={cx('tt')}>
          <NameLine name={row.name} attempt={row.attempt} from={row.from} fromLabel={row.fromLabel} />
          <span className={cx('act')}>{row.activity}</span>
        </span>
      </button>
    )
  }
  return (
    <button
      type="button"
      className={cx('arow', `s-${row.status}`, row.linger && 'linger', leaving && 'folding')}
      data-key={row.key}
      data-id={row.id}
      data-open={target}
      aria-label={row.aria}
      tabIndex={leaving ? -1 : undefined}
      onClick={onClick}
      ref={ref}
    >
      <AgentNode status={row.status} glyph={row.glyph} />
      <span className={cx('tt')}>
        <NameLine name={row.name} attempt={row.attempt} from={row.from} fromLabel={row.fromLabel} />
        <span className={cx('l2')}>
          <span className={cx('act')} style={row.failed ? BAD : undefined}><Swap text={row.activity} /></span>
          <span className={cx('el')}>{row.elapsed}</span>
        </span>
      </span>
    </button>
  )
})

export interface MoreRowProps { text: string; aria: string; leaving?: boolean }

/** "+3 more agents" under the fourth row of a lane (5.6): opens the Activity layer. */
export const MoreRow = memo(function MoreRow({ text, aria, leaving = false }: MoreRowProps) {
  const pane = usePane()
  const ref = useRef<HTMLButtonElement>(null)
  useFocusRescue(ref, leaving, 'row')
  return (
    <button type="button" className={cx('more-row', leaving && 'folding')} data-key="more" data-open="log" aria-label={aria} tabIndex={leaving ? -1 : undefined} onClick={() => { pane.open('log') }} ref={ref}>
      {text}
    </button>
  )
})
