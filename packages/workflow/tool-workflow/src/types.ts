/**
 * Browser-safe durable workflow-record events written by the model-facing
 * workflow tool into its calling parent Session.
 *
 * @module @cortex/tool-workflow/types
 */

import type { SessionId } from '@cortex/session/types'
import type { SessionProjectionSummaryExcluded } from '@cortex/session-projection/types'
import type {
  WorkflowAgentOutcome, WorkflowRunId, WorkflowStopReason,
} from '@cortex/workflow/types'

/** Opens one durable top-level workflow run record. */
export interface ToolWorkflowRunStartData {
  readonly runId: WorkflowRunId
  readonly name: string
}

/**
 * Records the ordered phase plan declared by `meta.phases`, written after the
 * run-start record and before any member starts.
 */
export interface ToolWorkflowPhasesPlannedData {
  readonly runId: WorkflowRunId
  /** Declared phase titles in `meta.phases` order. */
  readonly phases: readonly string[]
}

/** Records one workflow member after its child Session is published. */
export interface ToolWorkflowAgentStartData {
  readonly runId: WorkflowRunId
  readonly seq: number
  readonly label: string
  readonly phase?: string
  readonly childId: SessionId
}

/** Settles one previously started workflow member. */
export interface ToolWorkflowAgentEndData {
  readonly runId: WorkflowRunId
  readonly seq: number
  readonly outcome: WorkflowAgentOutcome
}

/** Settles one workflow run after its live resources reach quiescence. */
export interface ToolWorkflowRunEndData {
  readonly runId: WorkflowRunId
  readonly stopReason: WorkflowStopReason
}

/** Settlement status of one workflow run or member in the `workflowRuns` projection. */
export type WorkflowRunRecordStatus = 'running' | 'completed' | 'failed' | 'cancelled'

/**
 * One started member in the `workflowRuns` projection. `phase` preserves the
 * durable distinction between an omitted phase (`null`) and an empty title
 * (`''`). `endedAt` is absent while the member is still running.
 */
export interface WorkflowRunMemberRecord {
  /** One-based start order inside the run; pairs the member start and end. */
  readonly seq: number
  /** Display identity: the child's label (its prompt's first line by default). */
  readonly label: string
  /** Progress phase at start; `null` when the call carried none. */
  readonly phase: string | null
  /** Child Session identity for the member's conversation. */
  readonly childId: SessionId
  /** Settlement status; `running` until the durable end record arrives. */
  readonly status: WorkflowRunRecordStatus
  /** Unix epoch milliseconds when the member's start record was written. */
  readonly startedAt: number
  /** Unix epoch milliseconds when the member's end record was written. */
  readonly endedAt?: number | undefined
}

/**
 * One top-level run in the `workflowRuns` projection. A run without `endedAt`
 * may be live or interrupted; a reader distinguishes the two from the owning
 * Session's run state, because a durable record cannot tell them apart.
 */
export interface WorkflowRunRecord {
  /** Stable run identity, quoted from the record events. */
  readonly runId: WorkflowRunId
  /** Workflow name from the run's `meta.name`. */
  readonly name: string
  /** Settlement status; `running` until the durable end record arrives. */
  readonly status: WorkflowRunRecordStatus
  /** Unix epoch milliseconds when the run's start record was written. */
  readonly startedAt: number
  /** Unix epoch milliseconds when the run's end record was written. */
  readonly endedAt?: number | undefined
  /** Phase titles declared by the run's `meta.phases`, in declared order; empty without a plan. */
  readonly plannedPhases: readonly string[]
  /** Members in durable start order. */
  readonly members: readonly WorkflowRunMemberRecord[]
}

/**
 * Wire payload of the `workflowRuns` projection: every top-level workflow run
 * recorded in the Session, in run-start order. The projection is a read model
 * over `tool-workflow/*` records and never changes execution.
 */
export interface WorkflowRunsProjection {
  readonly runs: readonly WorkflowRunRecord[]
}

declare module '@cortex/session-projection/types' {
  interface SessionProjectionMap {
    /**
     * Durable top-level workflow runs recorded in the Session. Excluded from
     * Session summary payloads: the run tree grows with every member and only
     * an opened Session renders it.
     */
    workflowRuns: SessionProjectionSummaryExcluded<WorkflowRunsProjection>
  }
}

declare module '@cortex/session/types' {
  interface SessionEventMap {
    /**
     * Opens one top-level workflow record.
     * @param data - stable run identity and display name.
     */
    'tool-workflow/run-start': ToolWorkflowRunStartData
    /**
     * Records the run's ordered phase plan before any member starts.
     * @param data - run identity and the declared phase titles in order.
     */
    'tool-workflow/phases-planned': ToolWorkflowPhasesPlannedData
    /**
     * Records one published workflow member.
     * @param data - run identity, member sequence, display identity, and child Session.
     */
    'tool-workflow/agent-start': ToolWorkflowAgentStartData
    /**
     * Records one member settlement.
     * @param data - run identity, paired member sequence, and outcome.
     */
    'tool-workflow/agent-end': ToolWorkflowAgentEndData
    /**
     * Closes one workflow record after cleanup.
     * @param data - stable run identity and terminal reason.
     */
    'tool-workflow/run-end': ToolWorkflowRunEndData
  }
}
