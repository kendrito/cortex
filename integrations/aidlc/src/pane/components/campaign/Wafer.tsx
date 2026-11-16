/**
 * The wafer in module rows (FINAL-DESIGN 8.1 item 4; mockup campaignHTML `wafer` and its keydown
 * handler): one row per module (name, cells in plan order wrapping inside the row, percent verified).
 *
 * - Up to 600 units every cell is a button that opens its unit; the wafer is one tab stop and the arrow
 *   keys move it (left and right one cell, up and down 20 cells, in document order, clamped).
 * - Above 600 units a cell stands for a fixed group of 10 units in the least advanced state of its
 *   group, the row is the button and opens the module's unit list, and a scale line says so.
 *
 * Each row is memoised on its own view row (structurally shared by the model, keyed by module, so its
 * identity changes only when its unit string or percent does), its selected and focused cell, and the
 * names of its own units: an update elsewhere redraws no row (D.1). Clicks and keys are delegated to
 * the wafer, so a cell carries no handler of its own. The tab stop is the wafer's state, seeded on mount
 * from the shell's `ui.waferFocus` (written here by the arrow keys and by a full-screen unit open), so it
 * keeps its cell when the wafer is drawn anew; in full screen every unit open puts it on the opened unit,
 * a repeat open of the selected unit included (mockup open()).
 */

import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import type { CampaignView, WaferRowView } from '../../model/index.js'
import { CAMPAIGN } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { cellName, cellState, sameNamesInRange, tabStop, waferOrder, waferStep } from './facts.js'

type WaferView = NonNullable<CampaignView['wafer']>

export interface WaferProps {
  wafer: WaferView
  /** The unit whose view is open (its cell is marked), or null. */
  selected: number | null
  /** A full-screen unit selection the tab stop follows (mockup `open()` sets `waferFocus`), or null. */
  follow: number | null
  /** The campaign is an in-place refactor (`CampaignView.refactor`): a cell being changed reads "refactoring". */
  refactor: boolean
}

export const Wafer = memo(function Wafer({ wafer, selected, follow, refactor }: WaferProps) {
  const pane = usePane()
  const ref = useRef<HTMLDivElement>(null)
  // the tab stop survives a remount (docked and full screen, loading, the plan column): it starts where the
  // shell's `ui.waferFocus` left it (mockup: `waferFocus` is global), unless a full-screen selection leads
  const [focus, setFocus] = useState<number>(() => follow ?? pane.ui().waferFocus)
  // the tab stop follows a new full-screen selection (state adjusted during render, the React pattern for derived state)
  const followed = useRef<number | null>(follow)
  if (follow !== followed.current) {
    followed.current = follow
    if (follow !== null && follow !== focus) setFocus(follow)
  }
  const order = useMemo(() => (wafer.grouped ? [] : waferOrder(wafer.rows)), [wafer.grouped, wafer.rows])
  const stop = wafer.grouped ? null : tabStop(order, focus)

  const onClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const t = e.target as Element
    const cell = t.closest?.('button[data-cell]')
    if (cell) {
      e.preventDefault()
      const index = Number(cell.getAttribute('data-cell'))
      // full screen, the selection already on this cell: `follow` does not change, so the stop would stay
      // where the arrows left it; mockup open() puts it back on the opened unit at every full-screen open
      // (docked, `followed.current` is null and the stop stays where it is, as in the mockup)
      if (index === followed.current) setFocus(index)
      pane.open(`unit:${String(index)}`)
      return
    }
    const row = t.closest?.('button[data-open]')
    if (row && ref.current?.contains(row)) { e.preventDefault(); pane.open(row.getAttribute('data-open')!) }
  }, [pane])

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const cell = (e.target as Element).closest?.('button[data-cell]')
    if (!cell) return
    const next = waferStep(order, Number(cell.getAttribute('data-cell')), e.key)
    if (next === null) return
    e.preventDefault()
    setFocus(next)
    pane.setUi({ waferFocus: next })
    ref.current?.querySelector<HTMLElement>(`button[data-cell="${String(next)}"]`)?.focus()
  }, [order, pane])

  return (
    <div ref={ref} className={cx('wafer kd')} role="group" aria-label={wafer.label} onClick={onClick} onKeyDown={wafer.grouped ? undefined : onKeyDown}>
      {wafer.rows.map(row => {
        const end = row.offset + row.cells.length
        const inRow = (i: number | null): number => (i !== null && i >= row.offset && i < end ? i : -1)
        return <WaferRow key={row.key} row={row} grouped={wafer.grouped} names={wafer.names} refactor={refactor} sel={inRow(selected)} stop={inRow(stop)} />
      })}
      {wafer.grouped && wafer.scale && <div className={cx('wscale')}>{wafer.scale}</div>}
    </div>
  )
})

interface WaferRowProps {
  row: WaferRowView
  grouped: boolean
  names: Readonly<Record<number, string>>
  /** In-place refactor: the cell labels say "refactoring" for a unit being changed. */
  refactor: boolean
  /** Selected unit in this row, or -1. */
  sel: number
  /** The wafer's tab stop if it is in this row, or -1. */
  stop: number
}

function sameRow(a: WaferRowProps, b: WaferRowProps): boolean {
  if (a.row !== b.row || a.grouped !== b.grouped || a.refactor !== b.refactor || a.sel !== b.sel || a.stop !== b.stop) return false
  return b.grouped || sameNamesInRange(a.names, b.names, b.row.offset, b.row.offset + b.row.cells.length)
}

const WaferRow = memo(function WaferRow({ row, grouped, names, refactor, sel, stop }: WaferRowProps) {
  const cells = row.cells
  if (grouped) {
    const groups: ReactElement[] = []
    for (let i = 0; i < cells.length; i++) groups.push(<i key={i} className={cx(cellState(cells[i]!))} />)
    return (
      <button type="button" className={cx('wrow')} data-open={`modlist:${row.key}`} aria-label={row.aria ?? undefined}>
        <span className={cx('wn')}>{row.module}</span>
        <span className={cx('cells')}>{groups}</span>
        <span className={cx('wp')}>{row.pct}%</span>
      </button>
    )
  }
  const buttons: ReactElement[] = []
  for (let i = 0; i < cells.length; i++) {
    const index = row.offset + i
    const state = cellState(cells[i]!)
    buttons.push(
      <button key={i} type="button" className={cx(state, index === sel && 'sel')} data-open={`unit:${String(index)}`} data-cell={index}
        tabIndex={index === stop ? 0 : -1} aria-label={CAMPAIGN.cellAria(cellName(names, row.key, index), state, refactor)} />,
    )
  }
  return (
    <div className={cx('wrow')}>
      <span className={cx('wn')}>{row.module}</span>
      <span className={cx('cells')}>{buttons}</span>
      <span className={cx('wp')}>{row.pct}%</span>
    </div>
  )
}, sameRow)
