/**
 * The campaign's detail views, shown in the docked layer and in the full-screen inspector (FINAL-DESIGN
 * 5.8, 8.5; mockup detailHTML 'unit', 'mod' and 'inflight'). A08c's layers content hands these three
 * selection kinds to `CampaignDetail` (same props as the shell's LayerBody region).
 *
 * - Unit: name, module, state pill, the five-step track with labels, the evidence level, then a
 *   definition list (golden pairs, fuzz parity, coverage, lint, unsafe blocks, attempts and repair rounds,
 *   agent, model, target file that opens). The evidence record is fetched when the view opens and again
 *   when the unit's state changes; until it arrives the list keeps its rows, and the level is named only
 *   from a record of the unit's current state, else "Evidence: not read yet", or that it could not be
 *   read when the fetch failed (see facts.ts `unitFacts`).
 * - Module: id, counts as pills, then every unit of the module as a unit row.
 * - Units in flight: the count sentence and every active unit.
 */

import { Fragment, memo, useEffect, useRef } from 'react'
import type { UnitEvidence } from '../../../contract/index.js'
import { CAMP, DETAIL, UNIT_GROUP, pathSegments } from '../../model/index.js'
import type { SelectionView } from '../../model/index.js'
import { useFrameRender, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { PathText } from '../shell/NowCard.js'
import type { LayerBodyProps } from '../shell/regions.js'
import { cellState, evidenceId, moduleIdOf, moduleRows, unitFacts, type UnitFact } from './facts.js'
import { UnitRow, UnitTrack } from './UnitParts.js'

type UnitSel = Extract<SelectionView, { kind: 'unit' }>
type ModSel = Extract<SelectionView, { kind: 'mod' }>
type InflightSel = Extract<SelectionView, { kind: 'inflight' }>

/** The detail view for a campaign selection (unit, module, units in flight), or null for any other kind. */
export function CampaignDetail({ view, selection }: LayerBodyProps) {
  if (selection.kind === 'unit') return <UnitView key={selection.key} sel={selection} lintTool={view.campaign?.evidence?.lint.title ?? null} />
  if (selection.kind === 'mod') return <ModuleView sel={selection} />
  if (selection.kind === 'inflight') return <InflightView sel={selection} />
  return null
}

/* ------------------------------------------------------------------ unit */

const EVIDENCE_CACHE = 32

/**
 * The unit's evidence record, fetched through `PaneActions.fetchUnit` by `id` (facts.ts `evidenceId`: the
 * contract id of an active or parked unit, else the index) when the view opens and when the unit's state
 * changes (the record changes with it). Records are kept by the unit's index, which never changes, while
 * its fetch id does (a unit that leaves the active set loses its contract id in the snapshot: reviewing to
 * verified turns "poly::clip_ring" into "92"), so a refetch never blanks the list: the last record stays
 * until the new one lands. A failed fetch leaves what is there (the last record, or the provisional rows)
 * and is reported as `failed` for exactly the unit state it was made for, so the heading can say that the
 * evidence could not be read instead of "not read yet" for good; the next state change reads again.
 * A record of an earlier state fills the rows but never the heading's level (facts.ts `unitFacts` compares
 * the record's state with the unit's), so a verified unit that fails again never shows its old level.
 * The record (or the failure) that lands is drawn through the pane's update gate (`useFrameRender`,
 * MASTER-PLAN D.1), so it joins that frame's one commit instead of starting a second one; a render for any
 * other reason before the flush already reads it from the cache and the request is dropped.
 */
function useUnitEvidence(id: string, index: number, state: string): { ev: UnitEvidence | null; failed: boolean } {
  const pane = usePane()
  const cache = useRef(new Map<number, UnitEvidence>())
  /** The read that failed last, as state and `id`; a read for another id or state is not failed yet. */
  const failedFor = useRef<string | null>(null)
  const repaint = useFrameRender(useMotion().gate)
  const read = `${state}|${id}`
  useEffect(() => {
    let live = true
    pane.actions.fetchUnit(id).then(ev => {
      if (!live) return
      const c = cache.current
      c.delete(index); c.set(index, ev)
      if (c.size > EVIDENCE_CACHE) c.delete(c.keys().next().value!)
      failedFor.current = null
      repaint()
    }, () => {
      if (!live) return
      failedFor.current = read
      repaint()
    })
    return () => { live = false }
  }, [pane, id, index, state, read, repaint])
  return { ev: cache.current.get(index) ?? null, failed: failedFor.current === read }
}

const UnitView = memo(function UnitView({ sel, lintTool }: { sel: UnitSel; lintTool: string | null }) {
  const { ev, failed } = useUnitEvidence(evidenceId(sel), sel.index, sel.state)
  const { heading, facts } = unitFacts({ state: sel.state, agent: sel.agent, model: sel.model, lintTool }, ev, failed)
  return (
    <>
      <div className={cx('dt-k')}>{sel.kicker}</div>
      <h3 className={cx('dt-title code')} style={{ fontSize: 14, wordBreak: 'break-all' }}>{sel.title}</h3>
      <div className={cx('kv')}><span className={cx('pill')}><i className={cx('dot', sel.dot)} />{sel.stateWord}</span></div>
      <div style={{ margin: '4px 0 12px' }}><UnitTrack steps={sel.steps} aria={sel.trackAria} big /></div>
      <div className={cx('h4')} style={{ marginTop: 4 }}>{heading}</div>
      <dl className={cx('facts')}>
        {facts.map(f => <Fragment key={f.key}><dt>{f.label}</dt><dd><FactValue fact={f} /></dd></Fragment>)}
      </dl>
      {sel.message && (
        <>
          <div className={cx('h4')}>{CAMP.finding}</div>
          <div className={cx('gf', sel.parked && 'warn')} style={{ display: 'block' }}>{sel.message}</div>
        </>
      )}
    </>
  )
})

function FactValue({ fact }: { fact: UnitFact }) {
  const pane = usePane()
  if (fact.path !== null) {
    const path = fact.path
    return <button type="button" className={cx('link code')} data-act="noop" style={{ fontWeight: 400 }} onClick={e => { e.preventDefault(); pane.actions.openFile(path) }}><PathText segments={pathSegments(path)} /></button>
  }
  if (fact.tone === 'bad') return <span className={cx('tone-bad')}>{fact.value}</span>
  if (fact.code) return <span className={cx('code')}>{fact.value}</span>
  return <>{fact.value}</>
}

/* ------------------------------------------------------------------ module */

/**
 * Every unit of the module as a row (the model's `units`). With the unit string withheld (counts only,
 * above 2,000 units) the list holds only the active and parked units, so the module's grouped strip
 * leads it (facts.ts `moduleRows`).
 */
const ModuleView = memo(function ModuleView({ sel }: { sel: ModSel }) {
  const { rows, complete } = moduleRows(sel)
  const st = sel.stats
  const module = moduleIdOf(sel)
  return (
    <>
      <div className={cx('dt-k')}>{sel.kicker}</div>
      <h3 className={cx('dt-title code')} style={{ fontSize: 15 }}>{sel.title}</h3>
      <div className={cx('kv')}>
        <span className={cx('pill')}><i className={cx('dot ok')} />{CAMP.pillVerified(st.verified)}</span>
        <span className={cx('pill')}><i className={cx('dot run')} />{CAMP.pillInFlight(st.active)}</span>
        {st.failed > 0 && <span className={cx('pill')}><i className={cx('dot bad')} />{CAMP.pillRetrying(st.failed)}</span>}
        {st.parked > 0 && <span className={cx('pill')}><i className={cx('dot wait')} />{CAMP.pillParked(st.parked)}</span>}
      </div>
      <div className={cx('h4')}>{DETAIL.units}</div>
      {!complete && (
        <div className={cx('cells')} role="img" aria-label={CAMP.cellsGroupedLabel(module, UNIT_GROUP)} style={{ marginBottom: 6 }}>
          {Array.from(sel.detail.cells, (ch, i) => <i key={i} className={cx(cellState(ch))} />)}
        </div>
      )}
      {rows.map(r => <UnitRow key={r.key} row={r} />)}
    </>
  )
})

/* ------------------------------------------------------------------ units in flight */

const InflightView = memo(function InflightView({ sel }: { sel: InflightSel }) {
  return (
    <>
      <h3 className={cx('dt-title')}>{sel.title}</h3>
      <div className={cx('muted')} style={{ fontSize: 12.5, marginBottom: 8 }}>{sel.summary}</div>
      <div style={{ margin: '0 -10px' }}>{sel.rows.map(r => <UnitRow key={r.key} row={r} />)}</div>
    </>
  )
})
