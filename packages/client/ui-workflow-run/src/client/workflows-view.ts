/**
 * Pure view-model derivations for the Workflows sidebar: settle the durable
 * `workflowRuns` projection into display statuses, live durations, phase
 * groups, and status summaries. The component owns selection and clocks; all
 * duration and grouping rules live here so they can be tested without React.
 *
 * @module @cortex/client-ui-workflow-run/workflows-view
 */

import type { Translate } from '@cortex/client-ui-slots'
import type {
  WorkflowRunMemberRecord, WorkflowRunRecordStatus, WorkflowRunsProjection,
} from '@cortex/tool-workflow/types'
import { workflowPhaseKey } from './workflow-definition.ts'
import type { WorkflowRunKey } from './locales.ts'

/** Status shown for a run or member: the durable status, plus reader-only interruption. */
export type WorkflowDisplayStatus = WorkflowRunRecordStatus | 'interrupted'

/** One member row of the sidebar view. */
export interface WorkflowMemberView {
  /** Start order inside the run. */
  readonly seq: number
  /** Display label; the child's task by default. */
  readonly label: string
  /** Progress phase, preserving absent (`null`) versus empty (`''`). */
  readonly phase: string | null
  /** Display status. */
  readonly status: WorkflowDisplayStatus
  /** Duration in milliseconds: settled length, or live length when running. */
  readonly durationMs: number
  /** Whether this member is still running. */
  readonly running: boolean
}

/** One phase group in display order: declared plan order first, then first member start. */
export interface WorkflowPhaseView {
  /** Stable group key carrying absent versus empty phase identity. */
  readonly key: string
  /** Exact phase identity. */
  readonly phase: string | null
  /** Members in start order. */
  readonly members: readonly WorkflowMemberView[]
  /** Whether the run's `meta.phases` declared this phase. */
  readonly planned: boolean
  /** Whether the phase has no started member yet (a declared phase awaiting work). */
  readonly pending: boolean
}

/** One run row and its detail view. */
export interface WorkflowRunView {
  /** Stable run identity. */
  readonly runId: string
  /** Workflow name. */
  readonly name: string
  /** Display status. */
  readonly status: WorkflowDisplayStatus
  /** Live when the Session and the run are both running. */
  readonly active: boolean
  /** Elapsed milliseconds for the whole run. */
  readonly durationMs: number
  /** Members in start order. */
  readonly members: readonly WorkflowMemberView[]
  /** Phase groups in declared-plan order, then in first-start order for undeclared phases. */
  readonly phases: readonly WorkflowPhaseView[]
  /** Non-zero status counts, in display order. */
  readonly counts: readonly StatusCount[]
}

/** One status and its count in a summary line. */
export interface StatusCount {
  /** Counted status. */
  readonly status: WorkflowDisplayStatus
  /** Members in that status. */
  readonly count: number
}

const STATUS_ORDER: readonly WorkflowDisplayStatus[] = [
  'running', 'failed', 'cancelled', 'interrupted', 'completed',
]

const EMPTY_COUNTS: Readonly<Record<WorkflowDisplayStatus, number>> = {
  running: 0,
  failed: 0,
  cancelled: 0,
  interrupted: 0,
  completed: 0,
}

/**
 * Settle a durable status against the owning Session's run state: a run with no
 * end record is interrupted, not running, once its Session is no longer live.
 * @param status - durable projection status.
 * @param sessionRunning - whether the owning Session is currently running.
 * @returns the display status.
 */
export function displayStatus(
  status: WorkflowRunRecordStatus,
  sessionRunning: boolean,
): WorkflowDisplayStatus {
  return status === 'running' && !sessionRunning ? 'interrupted' : status
}

/** The job-row fields liveness reads; structurally one client `JobView`. */
export interface WorkflowJobRow {
  /** Producer kind; `workflow` for a background workflow run. */
  readonly kind: string
  /** Job lifecycle state. */
  readonly status: string
}

/**
 * Whether a background workflow job is still live for a Session. A background
 * run outlives the turn that started it, so the Session's own running state
 * alone would misreport its open records as interrupted.
 * @param rows - the Session's job rows, absent while no roster is known.
 * @returns true while any workflow job is running or stopping.
 */
export function hasLiveWorkflowJob(rows: readonly WorkflowJobRow[] | undefined): boolean {
  return rows?.some(row => row.kind === 'workflow' && (row.status === 'running' || row.status === 'stopping')) ?? false
}

/**
 * Duration of one run or member at the given instant.
 * @param startedAt - epoch milliseconds of the start record.
 * @param endedAt - epoch milliseconds of the end record, when settled.
 * @param now - current epoch milliseconds.
 * @returns non-negative elapsed milliseconds.
 */
export function durationOf(startedAt: number, endedAt: number | undefined, now: number): number {
  return Math.max(0, (endedAt ?? now) - startedAt)
}

/**
 * Count members by display status, dropping zero entries.
 * @param members - member views to summarize.
 * @returns counts in display order.
 */
export function summarizeCounts(members: readonly WorkflowMemberView[]): readonly StatusCount[] {
  const counts = { ...EMPTY_COUNTS }
  for (const member of members) counts[member.status] += 1
  return STATUS_ORDER
    .filter(status => counts[status] > 0)
    .map(status => ({ status, count: counts[status] }))
}

/**
 * Group member views by exact phase identity. Declared phases come first in
 * their declared order, each present before its first member starts; phases
 * that only members created follow in first-start order, and both kinds keep
 * the exact absent (`null`) versus empty (`''`) identity.
 * @param members - member views in start order.
 * @param plannedPhases - declared phase titles from the run's `meta.phases`, in order.
 * @returns phase groups in display order.
 */
export function groupPhases(
  members: readonly WorkflowMemberView[],
  plannedPhases: readonly string[] = [],
): readonly WorkflowPhaseView[] {
  const groups = new Map<string, { phase: string | null; planned: boolean; members: WorkflowMemberView[] }>()
  for (const title of plannedPhases) {
    const key = workflowPhaseKey(title)
    // A restored projection can repeat a title; the engine rejects duplicates
    // before a run exists, and one display group per exact identity stays stable.
    if (groups.has(key)) continue
    groups.set(key, { phase: title, planned: true, members: [] })
  }
  for (const member of members) {
    const key = workflowPhaseKey(member.phase)
    let group = groups.get(key)
    if (group === undefined) {
      group = { phase: member.phase, planned: false, members: [] }
      groups.set(key, group)
    }
    group.members.push(member)
  }
  return [...groups].map(([key, group]) => ({
    key,
    phase: group.phase,
    members: group.members,
    planned: group.planned,
    pending: group.members.length === 0,
  }))
}

function memberView(
  member: WorkflowRunMemberRecord,
  sessionRunning: boolean,
  now: number,
): WorkflowMemberView {
  const status = displayStatus(member.status, sessionRunning)
  return {
    seq: member.seq,
    label: member.label,
    phase: member.phase,
    status,
    durationMs: durationOf(member.startedAt, member.endedAt, now),
    running: member.status === 'running' && sessionRunning,
  }
}

/**
 * Settle the projection into sidebar run views.
 * @param projection - current `workflowRuns` value, absent when the deployment has no tool.
 * @param sessionRunning - whether the owning Session is currently running.
 * @param now - current epoch milliseconds for live durations.
 * @returns runs in start order.
 */
export function buildRunViews(
  projection: WorkflowRunsProjection | undefined,
  sessionRunning: boolean,
  now: number,
): readonly WorkflowRunView[] {
  if (projection === undefined) return []
  return projection.runs.map((run) => {
    const members = run.members.map(member => memberView(member, sessionRunning, now))
    return {
      runId: run.runId,
      name: run.name,
      status: displayStatus(run.status, sessionRunning),
      active: run.status === 'running' && sessionRunning,
      durationMs: durationOf(run.startedAt, run.endedAt, now),
      members,
      phases: groupPhases(members, run.plannedPhases),
      counts: summarizeCounts(members),
    }
  })
}

/**
 * Format an elapsed duration with the namespace's unit copy.
 * @param milliseconds - elapsed milliseconds.
 * @param t - namespace-bound translate function.
 * @returns localized duration text.
 */
export function formatDuration(milliseconds: number, t: Translate<WorkflowRunKey>): string {
  const seconds = Math.floor(milliseconds / 1000)
  if (seconds < 60) return t('sidebar.duration.seconds', { seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('sidebar.duration.minutes', { minutes, seconds: seconds % 60 })
  const hours = Math.floor(minutes / 60)
  return t('sidebar.duration.hours', { hours, minutes: minutes % 60 })
}
