/**
 * Task detail (FINAL-DESIGN 5.6 "Inline task detail", 5.8 "Task"; mockup taskDetailHTML): the gate list,
 * the folded lines for the gates not shown ("Not yet checked: ...", "Off in this profile: ..."), the facts
 * grid (requirements as pills that open the requirement, "None" for a task that cites none, sub-tasks as one row of segments, at most six,
 * each filled by its own progress, dependencies, review, file) and "Gate results as of 14:14", which is
 * never older than a time on a row above it (the model computes it).
 *
 * The same content draws inline in a docked lane (the model lists only gates that ran) and in the
 * full-screen inspector (all eight rows); A08c's inspector composes this component.
 */

import { memo } from 'react'
import { DETAIL, type SubsView, type TaskDetailView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { GateList } from './GateList.js'

export interface TaskDetailProps { detail: TaskDetailView }

export const TaskDetail = memo(function TaskDetail({ detail }: TaskDetailProps) {
  const pane = usePane()
  const d = detail
  return (
    <>
      <GateList taskId={d.id} label={d.label} gates={d.gates} staleTimes={d.staleTimes} />
      {d.notYetChecked && <div className={cx('fold-line')}>{d.notYetChecked}</div>}
      {d.offInProfile && <div className={cx('fold-line')}>{d.offInProfile}</div>}
      <dl className={cx('facts')}>
        <dt>{DETAIL.facts.requirements}</dt>
        <dd>
          {d.requirements.length === 0 ? DETAIL.noReqs : (
            <span className={cx('pills')}>
              {d.requirements.map(q => (
                <button type="button" key={q} className={cx('pill req')} data-open={`req:${q}`} onClick={() => { pane.open(`req:${q}`) }}>{q}</button>
              ))}
            </span>
          )}
        </dd>
        <dt>{DETAIL.facts.subtasks}</dt>
        <dd><SubTasks subs={d.subs} /></dd>
        <dt>{DETAIL.facts.dependsOn}</dt>
        <dd>{d.depends}</dd>
        <dt>{DETAIL.facts.review}</dt>
        <dd>{d.review}</dd>
        <dt>{DETAIL.facts.file}</dt>
        <dd>
          <button
            type="button"
            className={cx('link code ell')}
            data-act="openfile"
            title={d.file}
            style={{ fontWeight: 400, maxWidth: '100%', display: 'block' }}
            onClick={() => { pane.actions.openFile(d.file) }}
          >
            {d.file}
          </button>
        </dd>
      </dl>
      <div className={cx('asof')}>{d.asOf}</div>
    </>
  )
})

/**
 * "1 of 3 done", then one row of segments, one per sub-task (at most six), each filled by its own progress
 * on a visible track, "+2 more" (5.6 r1: never stacked full-width bars).
 */
const SubTasks = memo(function SubTasks({ subs }: { subs: SubsView }) {
  return (
    <div className={cx('subs')}>
      <span>{subs.text}</span>
      <span className={cx('subseg')} role="img" aria-label={subs.aria}>
        {subs.segments.map((s, i) => <i key={i} className={cx(s.full && 'full') || undefined} title={s.tip}><b style={{ width: `${String(s.pct)}%` }} /></i>)}
        {subs.more && <span className={cx('more')}>{subs.more}</span>}
      </span>
    </div>
  )
})
