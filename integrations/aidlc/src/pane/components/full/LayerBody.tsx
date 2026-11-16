/**
 * The layers content (FINAL-DESIGN 5.8, 8.5; mockup detailHTML): one view per selection kind, drawn in the
 * docked layer (Requirements, Agent, Activity, Unit, Module, Units in flight) and in the full-screen
 * inspector (also Task and a group station's list). The container (layer or inspector) is the shell's or
 * FullLayout's; this draws only what is inside it.
 *
 * The campaign's Unit, Module and Units-in-flight views are A08d's `CampaignDetail` (campaign/Details.tsx),
 * composed here so the docked layer and the inspector draw the same one.
 *
 * Lazy parts (FINAL-DESIGN 12.5): a requirement's covering tests are fetched when the view opens (and
 * again when its coverage moves), through the pane's actions; nothing is fetched for a view that is not
 * open. (A unit's evidence is fetched the same way inside A08d's unit view.)
 */

import { memo, useEffect } from 'react'
import type { RequirementDetail } from '../../../contract/index.js'
import { DETAIL, FULL, type LogEntry, type PaneView, type SelectionView } from '../../model/index.js'
import { useFrameState, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { AgentRow } from '../lanes/AgentRow.js'
import { GateRing } from '../lanes/GateRing.js'
import { TaskDetail } from '../lanes/TaskDetail.js'
import { CampaignDetail } from '../campaign/index.js'
import { LogRow, PlanRow, dotTone } from './parts.js'

export interface LayerBodyProps {
  view: PaneView
  selection: SelectionView
  /** Drawn in the full-screen inspector (true) or the docked layer (false). */
  inspector: boolean
}

type Sel<K extends SelectionView['kind']> = Extract<SelectionView, { kind: K }>

const F125 = { fontSize: 12.5 } as const
const STRONG_FIRST = { fontWeight: 500, color: 'var(--aidlc-ink)' } as const

/** mockup detailHTML(sel): the view for one selection. */
export const LayerBody = memo(function LayerBody({ view, selection, inspector }: LayerBodyProps) {
  const s = selection
  switch (s.kind) {
    case 'task': return <TaskView s={s} />
    case 'agent': return <AgentView s={s} />
    case 'orch': return <OrchView s={s} />
    case 'req': return <ReqView s={s} />
    case 'reqs': return <ReqsView s={s} />
    case 'log': return <LogView s={s} />
    // the campaign's views are A08d's (requests/A08d.md item 8): one copy for the docked layer and the inspector
    case 'mod': case 'unit': case 'inflight': return <CampaignDetail view={view} selection={s} inspector={inspector} />
    case 'group': return <GroupView s={s} />
  }
})

function Pill({ dot, text }: { dot: string | null; text: string }) {
  return <span className={cx('pill')}>{dot && <i className={cx('dot', dot)} />}{text}</span>
}

const TaskView = memo(function TaskView({ s }: { s: Sel<'task'> }) {
  return (
    <>
      <div className={cx('dt-k')}>{s.kicker}</div>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('kv')}><Pill dot={dotTone(s.tone)} text={s.word} /></div>
      <TaskDetail detail={s.detail} />
      <div className={cx('h4')}>{s.agentsTitle}</div>
      {s.agents.length ? s.agents.map(a => <AgentRow key={a.key} row={a} variant="list" />) : <div className={cx('muted')} style={F125}>{s.empty}</div>}
      {s.folded && <div className={cx('muted')} style={{ fontSize: 12, marginTop: 6 }}>{s.folded}</div>}
    </>
  )
})

const AgentView = memo(function AgentView({ s }: { s: Sel<'agent'> }) {
  const pane = usePane()
  const station = s.station
  return (
    <>
      <div className={cx('dt-k')}>{s.kicker}</div>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('kv')}>
        <Pill dot={dotTone(s.dot)} text={s.status} />
        {station && <button type="button" className={cx('pill')} data-open={station.sel} onClick={() => { pane.open(station.sel) }}>{station.label}</button>}
        {s.model && <Pill dot={null} text={s.model} />}
        <Pill dot={null} text={s.tokens} />
        <Pill dot={null} text={s.elapsed} />
      </div>
      <div className={cx('h4')}>{DETAIL.startedBy}</div>
      <div style={F125}>{s.startedBy}</div>
      <div className={cx('h4')}>{DETAIL.activity}</div>
      <div className={cx('hist')}>
        {s.history.map((h, i) => <div key={i}><span>{h.time}</span>{h.current ? <b style={STRONG_FIRST}>{h.text}</b> : h.text}</div>)}
      </div>
      {s.lastError && <><div className={cx('h4')}>{DETAIL.lastError}</div><div className={cx('tone-bad')} style={F125}>{s.lastError}</div></>}
      <div style={{ marginTop: 16 }}>
        <button type="button" className={cx('btn ghost')} data-act="openagent" onClick={() => { pane.actions.openAgent(s.agentId) }}>{DETAIL.openConversation}</button>
      </div>
    </>
  )
})

/** The activity list (mockup recentHTML without keys): newest first, or "Nothing yet." */
export function History({ entries, empty }: { entries: readonly LogEntry[]; empty: string }) {
  return (
    <div className={cx('hist')}>
      {entries.length ? entries.map(e => <LogRow key={e.key} entry={e} />) : <div className={cx('none')}>{empty}</div>}
    </div>
  )
}

const OrchView = memo(function OrchView({ s }: { s: Sel<'orch'> }) {
  return (
    <>
      <div className={cx('dt-k')}>{s.kicker}</div>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('kv')}><Pill dot={dotTone(s.dot)} text={s.status} />{s.model && <Pill dot={null} text={s.model} />}</div>
      <div className={cx('h4')}>{DETAIL.doing}</div>
      <div style={F125}>{s.doing}</div>
      <div className={cx('h4')}>{DETAIL.recent}</div>
      <History entries={s.recent} empty={s.empty} />
    </>
  )
})

/** The honest line when the requirement route failed: a failed request is not "No result yet" (hand-off review H5-18). */
export const TESTS_FAILED: string = FULL.tests.failed

/** The one line under "Covering tests" while the read is pending, so the block is never empty (hand-off review R3-10). */
export const TESTS_LOADING: string = FULL.tests.loading

/** The lines under "Covering tests" from the requirement route (mockup: "TEST-014-01, passed", "Tagged test found, no result file", "No result yet"). */
export function testLines(d: Pick<RequirementDetail, 'tests'> | null): string[] {
  if (!d || d.tests.length === 0) return [FULL.tests.none]
  return d.tests.map(t => (t.status === 'static' ? FULL.tests.staticOnly : FULL.tests.line(t.id, FULL.tests.word[t.status] ?? t.status)))
}

const ReqView = memo(function ReqView({ s }: { s: Sel<'req'> }) {
  const pane = usePane()
  // a promise result: drawn in the frame's one render through the pane's update gate (D.1)
  const [tests, setTests] = useFrameState<{ id: string; lines: string[] } | null>(useMotion().gate, null)
  const id = s.requirementId
  useEffect(() => {
    let live = true
    pane.actions.fetchRequirement(id).then(d => { if (live) setTests({ id, lines: testLines(d) }) }, () => { if (live) setTests({ id, lines: [TESTS_FAILED] }) })
    return () => { live = false }
  }, [pane, id, s.covered, setTests])
  const lines = tests && tests.id === id ? tests.lines : null
  return (
    <>
      <div className={cx('dt-k')}>{s.kicker}</div>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('kv')}><span className={cx('pill cv', s.covered)}>{s.word}</span></div>
      <div className={cx('h4')}>{DETAIL.citedBy}</div>
      {s.citedBy.length
        ? s.citedBy.map(t => (
          <button type="button" key={t.id} className={cx('cl-row')} data-open={`task:${String(t.id)}`} onClick={() => { pane.open(`task:${String(t.id)}`) }}>
            <GateRing statuses={t.ring} size={16} /><span className={cx('n')}>{t.id}</span><span className={cx('ell')}>{t.title}</span>
          </button>
        ))
        : <div className={cx('muted')}>{s.empty}</div>}
      <div className={cx('h4')}>{DETAIL.coveringTests}</div>
      <div className={cx('muted')} style={F125}>{lines ? lines.map((l, i) => <div key={i}>{l}</div>) : <div>{TESTS_LOADING}</div>}</div>
    </>
  )
})

const ReqsView = memo(function ReqsView({ s }: { s: Sel<'reqs'> }) {
  const pane = usePane()
  return (
    <>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('muted')} style={{ fontSize: 12.5, marginBottom: 8 }}>{s.summary}</div>
      {s.rows.map(q => (
        <button type="button" key={q.key} className={cx('reqrow')} data-open={`req:${q.id}`} onClick={() => { pane.open(`req:${q.id}`) }}>
          <span className={cx('id')}>{q.id}</span><span>{q.title}</span><span className={cx('cv', q.covered, 'kd')}>{q.word}</span>
        </button>
      ))}
    </>
  )
})

const LogView = memo(function LogView({ s }: { s: Sel<'log'> }) {
  const pane = usePane()
  return (
    <>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      <div className={cx('chips')} role="group" aria-label={FULL.filterLabel}>
        {s.filters.map(f => <button type="button" key={f.id} data-act={`filter-${f.id}`} aria-pressed={f.pressed} onClick={() => { pane.setUi({ actFilter: f.id }) }}>{f.label}</button>)}
      </div>
      <History entries={s.entries} empty={s.empty} />
    </>
  )
})

const GroupView = memo(function GroupView({ s }: { s: Sel<'group'> }) {
  return (
    <>
      <h3 className={cx('dt-title')}>{s.title}</h3>
      {s.rows.map(t => <PlanRow key={t.key} row={t} />)}
    </>
  )
})
