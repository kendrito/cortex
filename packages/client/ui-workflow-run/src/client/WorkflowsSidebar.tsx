/** Workflows panel: live runs, phases, and agents of this Session. */
import { useEffect, useMemo, useState } from 'react'
import { StateDot, type StateDotState } from '@cortex/client-ui-primitives'
import type { ObservableSnapshot } from '@cortex/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@cortex/client-ui-slots'
import type { SessionId } from '@cortex/session/types'
import type {} from '@cortex/client-ui-sidebar-right/client'
import type {} from '@cortex/tool-workflow/types'
import {
  buildRunViews, formatDuration, hasLiveWorkflowJob, type WorkflowDisplayStatus, type WorkflowJobRow,
  type WorkflowPhaseView, type WorkflowRunView,
} from './workflows-view.ts'
import type { WorkflowRunKey } from './locales.ts'
import css from './WorkflowsSidebar.module.css'

/** The job-roster fields the sidebar reads; structurally the client `JobsSnapshot`. */
export interface WorkflowJobsSnapshot {
  /** Job rows per watched Session id. */
  readonly rows: Readonly<Record<string, readonly WorkflowJobRow[]>>
}

/** Registration-side face: background-job liveness, empty without a jobs client. */
export interface WorkflowsSidebarInjected {
  hooks: {
    /** Client job rosters bound as `useJobs`; `undefined` while no jobs client is composed. */
    jobs: ObservableSnapshot<WorkflowJobsSnapshot | undefined>
  }
  /** Keep one Session's job roster current while the page is mounted; returns the stop function. */
  watchRows: (sessionId: SessionId) => () => void
}

/** Sidebar tab body props: Session-standard reads, job liveness, and this namespace's copy. */
export type WorkflowsSidebarProps =
  PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<'workflowRun'>
  & InjectFace<WorkflowsSidebarInjected>

const STATUS_KEYS = {
  running: 'status.running',
  completed: 'status.completed',
  failed: 'status.failed',
  cancelled: 'status.cancelled',
  interrupted: 'status.interrupted',
} as const satisfies Record<WorkflowDisplayStatus, WorkflowRunKey>

/** Map a display status onto the shared state dot. */
function dotState(status: WorkflowDisplayStatus): StateDotState {
  switch (status) {
    case 'running': return 'ongoing'
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'cancelled':
    case 'interrupted': return 'warning'
    /* v8 ignore next -- WorkflowDisplayStatus is closed and every variant is handled above. */
    default: return status satisfies never
  }
}

/** Phase title with the durable absent / empty distinction made readable. */
function phaseTitle(phase: string | null, t: WorkflowsSidebarProps['t']): string {
  if (phase === null) return t('phase.unassigned')
  return phase === '' ? t('phase.empty') : phase
}

/** One ticking instant while live work exists, frozen otherwise. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return undefined
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [active])
  return now
}

function MemberRow({ member, t }: {
  readonly member: WorkflowRunView['members'][number]
  readonly t: WorkflowsSidebarProps['t']
}) {
  return (
    <div className={css.member} data-member-status={member.status}>
      <span className={css.memberDot}><StateDot state={dotState(member.status)} /></span>
      <span className={css.memberLabel} title={member.label}>{member.label}</span>
      <span className={css.memberTiming} data-member-timing>
        {member.running
          ? t('sidebar.elapsed', { duration: formatDuration(member.durationMs, t) })
          : formatDuration(member.durationMs, t)}
      </span>
    </div>
  )
}

function PhaseSection({ phase, t }: {
  readonly phase: WorkflowPhaseView
  readonly t: WorkflowsSidebarProps['t']
}) {
  const count = phase.members.length
  return (
    <section className={css.phase} data-workflow-phase data-phase-pending={phase.pending ? '' : undefined}>
      <div className={css.phaseHeader}>
        <span className={css.phaseTitle}>{phaseTitle(phase.phase, t)}</span>
        <span className={css.phaseCount}>
          {phase.pending
            ? t('sidebar.phase.pending')
            : t(count === 1 ? 'sidebar.phase.agents.one' : 'sidebar.phase.agents.other', { count })}
        </span>
      </div>
      <div className={css.members}>
        {phase.members.map(member => <MemberRow key={member.seq} member={member} t={t} />)}
      </div>
    </section>
  )
}

function RunSummary({ run, t }: {
  readonly run: WorkflowRunView
  readonly t: WorkflowsSidebarProps['t']
}) {
  const count = run.members.length
  return (
    <div className={css.runHeader}>
      <span className={css.runTitle} title={run.name}>{run.name}</span>
      <span className={css.runStatus} data-run-status={run.status}>
        <StateDot state={dotState(run.status)} />
        <span>{t(STATUS_KEYS[run.status])}</span>
      </span>
      <span className={css.runMeta}>
        <span>{t(count === 1 ? 'sidebar.agents.one' : 'sidebar.agents.other', { count })}</span>
        <span>{formatDuration(run.durationMs, t)}</span>
      </span>
    </div>
  )
}

/**
 * Live run overview for the current Session: run selector, phases, and each
 * agent's task, status, and elapsed time. Read-only; runs come from the
 * durable `workflowRuns` projection, so the panel survives reloads and needs no
 * conversation transcript.
 * @param props - framework-bound Session reads and namespace copy.
 * @returns the Workflows panel.
 */
export function WorkflowsSidebar({
  sessionId, useProjection, useSessionStatus, useJobs, watchRows, t,
}: WorkflowsSidebarProps) {
  const projection = useProjection('workflowRuns')
  const statuses = useSessionStatus(value => value)
  useEffect(() => watchRows(sessionId), [watchRows, sessionId])
  // A background run keeps working after its turn ends, so a live workflow job
  // keeps open records live while the Session itself is idle.
  const backgroundLive = useJobs(state => hasLiveWorkflowJob(state?.rows[sessionId]))
  // Unknown status keeps a run live rather than misreporting it as interrupted.
  const sessionRunning = (statuses.get(sessionId)?.running ?? true) || backgroundLive
  const hasDurableLiveRun = projection?.runs.some(run => run.status === 'running') ?? false
  const now = useNow(hasDurableLiveRun && sessionRunning)
  const runs = useMemo(
    () => [...buildRunViews(projection, sessionRunning, now)].reverse(),
    [projection, sessionRunning, now],
  )
  const [selectedRunId, setSelectedRunId] = useState<string | undefined>(undefined)
  const fallbackRun = runs.find(run => run.active) ?? runs[0]
  const selected = runs.find(run => run.runId === selectedRunId) ?? fallbackRun
  const activeCount = runs.filter(run => run.active).length

  return (
    <section className={css.root} data-workflows-sidebar>
      <header className={css.header}>
        <span className={css.headerTitle}>{t('sidebar.title')}</span>
        <span className={css.headerMeta}>
          {runs.length === 0
            ? t('sidebar.runs.empty')
            : activeCount > 0
              ? t('sidebar.runs.active', { count: activeCount })
              : t('sidebar.runs.settled', { count: runs.length })}
        </span>
      </header>
      {runs.length === 0 || selected === undefined
        ? (
          <div className={css.empty} role="status">
            <span className={css.emptyTitle}>{t('sidebar.empty.title')}</span>
            <span className={css.emptyBody}>{t('sidebar.empty.body')}</span>
          </div>
        )
        : (
          <>
            <div className={css.runList} role="group" aria-label={t('sidebar.title')}>
              {runs.map(run => (
                <button
                  key={run.runId}
                  type="button"
                  aria-pressed={run.runId === selected.runId}
                  aria-label={t('sidebar.selectRun', { name: run.name })}
                  className={run.runId === selected.runId ? `${css.runRow} ${css.runRowSelected}` : css.runRow}
                  onClick={() => { setSelectedRunId(run.runId) }}
                >
                  <StateDot state={dotState(run.status)} />
                  <span className={css.runRowName}>{run.name}</span>
                  <span className={css.runRowElapsed}>{formatDuration(run.durationMs, t)}</span>
                </button>
              ))}
            </div>
            <div className={css.detail}>
              <RunSummary run={selected} t={t} />
              <div className={css.phases}>
                {selected.phases.length === 0
                  ? <span className={css.noMembers}>{t('run.empty')}</span>
                  : selected.phases.map(phase => <PhaseSection key={phase.key} phase={phase} t={t} />)}
              </div>
            </div>
          </>
        )}
    </section>
  )
}
