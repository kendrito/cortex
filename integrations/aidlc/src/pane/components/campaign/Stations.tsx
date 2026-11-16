/**
 * Module stations (FINAL-DESIGN 6.1 and 8.2; mockup the module branch of renderMap's node and
 * moduleDetailHTML). In a campaign the stations are modules in dependency order; a module's ring is
 * proportional: verified, in flight, mismatch and parked arcs on a hairline track. The ring itself is the
 * lanes' `ModRingSvg` (A08b, `lanes/GateRing.tsx`), which also draws it in the module lane header.
 *
 * - `ModStationBody`: the inside of a module node on the map (disc with ring and percent, label with the
 *   id and "17 of 31 verified"); A08c's map node is the button around it.
 * - `ModuleDetail`: an expanded module lane (counts line, the module's cells, the units agents work on,
 *   and above 600 units "Open the unit list"). It fills A08b's lane slot (`lanes/slots.ts`,
 *   `LANE_SLOTS.ModuleDetail = ModuleDetail`), so its props are the slot's `ModuleDetailProps`. Its cells
 *   are a group with the wafer's roving pattern: one tab stop, the arrow keys move it (left and right one
 *   cell, up and down 20, clamped), a click puts it on the clicked cell. The mockup's cells are never
 *   focusable; the lane makes them reachable by keyboard (requests/A08d.md item 15, deviation line).
 */

import { memo, useCallback, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import type { MapNodeView } from '../../model/index.js'
import { CAMP, CAMPAIGN, UNIT_GROUP } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { ModRingSvg } from '../lanes/GateRing.js'
import type { ModuleDetailProps } from '../lanes/slots.js'
import { usePane } from '../shell/context.js'
import { cellName, cellState, rangeStep, rangeStop } from './facts.js'
import { UnitRow } from './UnitParts.js'

type ModNode = Extract<MapNodeView, { kind: 'mod' }>

const FILL = { position: 'absolute', inset: 0 } as const
const W600 = { fontWeight: 600 } as const
const BLOCK = { display: 'block' } as const
const LIST_LINK = { fontSize: 12, alignSelf: 'flex-start' } as const

/** The inside of a module node on the map (mockup renderMap, `s.kind==='mod'`). */
export const ModStationBody = memo(function ModStationBody({ node }: { node: ModNode }) {
  return (
    <>
      <span className={cx('disc')}>
        <span className={cx('kd')} style={FILL}><ModRingSvg stats={node.stats} size={48} /></span>
        <b>{node.pct}<small>%</small></b>
      </span>
      <span className={cx('lbl')}>
        <span className={cx('who code')} style={W600}>{node.id}</span>
        <span className={cx('act')} style={BLOCK}><span className={cx(`tone-${node.lineTone}`, 'stw')}>{node.line}</span>{node.parked}</span>
      </span>
    </>
  )
})

type Names = Readonly<Record<number, string>>

/**
 * The slot's props plus, optionally, the unit names the campaign block knows (`view.campaign.wafer.names`)
 * for the cells' labels. The lane passes no names (Lane.tsx: `<Slot moduleId detail />`); then the labels
 * come from the detail's own `names` (the module's active and parked units, the same source as the wafer's
 * names, kept as one object across equal updates by the model). Every unit without a known name is
 * "<module> unit <n>" (the model's word), as on the wafer.
 *
 * `refactor` (`view.campaign.refactor`): the campaign is an in-place refactor, so a cell being changed
 * reads "refactoring". The lane passes none either; then it is the detail's own `refactor` when the model
 * gives one (requests/A08d.md item 31), else the translation word.
 */
export type CampaignModuleDetailProps = ModuleDetailProps & { names?: Names | undefined; refactor?: boolean | undefined }

/** The unit index of the module lane cell an event came from (`data-open="unit:<i>"` inside `group`), or null. */
function cellIndex(group: HTMLElement | null, target: EventTarget): number | null {
  const el = (target as Element).closest?.('button[data-open]') ?? null
  if (el === null || group === null || !group.contains(el)) return null
  const open = el.getAttribute('data-open')
  return open?.startsWith('unit:') ? Number(open.slice(5)) : null
}

/** An expanded module lane (mockup moduleDetailHTML), inside the lane's `.ldi`: a fragment, no wrapper. */
export const ModuleDetail = memo(function ModuleDetail({ moduleId, detail, names, refactor }: CampaignModuleDetailProps) {
  const pane = usePane()
  const ref = useRef<HTMLDivElement>(null)
  const labels = names ?? detail.names
  const inPlace = refactor ?? ('refactor' in detail && detail.refactor === true)
  const cells = detail.cells
  const first = detail.offset
  const count = detail.grouped ? 0 : cells.length
  // the lane's one tab stop (the wafer's roving pattern): the first cell until a key or a click moves it;
  // a stop that falls out of the module's range (the detail changed) goes back to the first cell
  const [focus, setFocus] = useState(first)
  const stop = rangeStop(first, count, focus)

  // clicks and keys are delegated to the cell group, so a cell carries no handler of its own
  const onCellClick = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const index = cellIndex(ref.current, e.target)
    if (index === null) return
    e.preventDefault()
    setFocus(index)
    pane.open(`unit:${String(index)}`)
  }, [pane])
  const onCellKey = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    const current = cellIndex(ref.current, e.target)
    if (current === null) return
    const next = rangeStep(first, count, current, e.key)
    if (next === null) return
    e.preventDefault()
    setFocus(next)
    ref.current?.querySelector<HTMLElement>(`button[data-open="unit:${String(next)}"]`)?.focus()
  }, [first, count])
  const openList = useCallback((e: MouseEvent) => { e.preventDefault(); pane.open(`modlist:${moduleId}`) }, [pane, moduleId])

  const items: ReactElement[] = []
  for (let i = 0; i < cells.length; i++) {
    const state = cellState(cells[i]!)
    if (detail.grouped) { items.push(<i key={i} className={cx(state)} />); continue }
    const index = first + i
    items.push(<button key={i} type="button" className={cx(state)} data-open={`unit:${String(index)}`} aria-label={CAMPAIGN.cellAria(cellName(labels, moduleId, index), state, inPlace)} tabIndex={index === stop ? 0 : -1} />)
  }
  return (
    <>
      <div className={cx('fold-line')}>{detail.summary}</div>
      {detail.grouped
        ? <div className={cx('cells')} role="img" aria-label={CAMP.cellsGroupedLabel(moduleId, UNIT_GROUP)}>{items}</div>
        : <div ref={ref} className={cx('cells')} role="group" aria-label={CAMP.cellsLabel(moduleId)} onClick={onCellClick} onKeyDown={onCellKey}>{items}</div>}
      {detail.rows.map(r => <UnitRow key={r.key} row={r} />)}
      {detail.openList && (
        <button type="button" className={cx('link')} data-open={`modlist:${moduleId}`} style={LIST_LINK} onClick={openList}>{detail.openList}</button>
      )}
    </>
  )
})
