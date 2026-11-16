/**
 * The `workflowRuns` session projection: a durable read model of every
 * top-level workflow run recorded by this tool, for client carriers that need
 * the run tree without replaying raw records. It folds only the five
 * `tool-workflow/*` events and never changes execution or record ownership.
 *
 * @module @cortex/tool-workflow/projection
 */

import { brandString } from '@cortex/brand'
import { z } from 'zod'
import type { ZodType } from 'zod'
import type { SessionEvent, SessionId } from '@cortex/session'
import type { ProjectionDefinition } from '@cortex/session-projection'
import type { WorkflowAgentOutcome, WorkflowRunId, WorkflowStopReason } from '@cortex/workflow'
import { assertNever } from '@cortex/util-values'
import type {
  WorkflowRunMemberRecord, WorkflowRunRecord, WorkflowRunRecordStatus, WorkflowRunsProjection,
} from './types.ts'

const sessionIdSchema = z.string().transform((value): SessionId => brandString<SessionId>(value))
const runIdSchema = z.string().transform((value): WorkflowRunId => brandString<WorkflowRunId>(value))

const memberSchema: ZodType<WorkflowRunMemberRecord> = z.object({
  seq: z.number().int().positive(),
  label: z.string(),
  phase: z.string().nullable(),
  childId: sessionIdSchema,
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().optional(),
}).strict()

const runSchema: ZodType<WorkflowRunRecord> = z.object({
  runId: runIdSchema,
  name: z.string(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().optional(),
  plannedPhases: z.array(z.string()),
  members: z.array(memberSchema),
}).strict()

const viewSchema: ZodType<WorkflowRunsProjection> = z.object({
  runs: z.array(runSchema),
}).strict()

const INITIAL: WorkflowRunsProjection = { runs: [] }

/** Map one member outcome onto the projection's settlement vocabulary. */
function memberStatus(outcome: WorkflowAgentOutcome): WorkflowRunRecordStatus {
  switch (outcome) {
    case 'completed': return 'completed'
    case 'failed': return 'failed'
    case 'cancelled': return 'cancelled'
    /* v8 ignore next -- WorkflowAgentOutcome is closed and every variant is handled above. */
    default: return assertNever(outcome)
  }
}

/** Map one run stop reason onto the projection's settlement vocabulary. */
function runStatus(stopReason: WorkflowStopReason): WorkflowRunRecordStatus {
  switch (stopReason) {
    case 'completed': return 'completed'
    case 'cancelled': return 'cancelled'
    case 'error': return 'failed'
    /* v8 ignore next -- WorkflowStopReason is closed and every variant is handled above. */
    default: return assertNever(stopReason)
  }
}

/**
 * Replace one run's projection row.
 * @param state - current projection value.
 * @param runId - run whose row changes.
 * @param update - pure row transition; returning the same row keeps the state reference.
 * @returns the updated value, or the same state when the run is absent or unchanged.
 */
function updateRun(
  state: WorkflowRunsProjection,
  runId: WorkflowRunId,
  update: (run: WorkflowRunRecord) => WorkflowRunRecord,
): WorkflowRunsProjection {
  const index = state.runs.findIndex(run => run.runId === runId)
  if (index < 0) return state
  const current = state.runs[index]
  /* v8 ignore next -- findIndex guarantees the element exists; the guard satisfies noUncheckedIndexedAccess. */
  if (current === undefined) return state
  const next = update(current)
  if (next === current) return state
  const runs = state.runs.slice()
  runs[index] = next
  return { runs }
}

/** Durable workflow-run read model for client carriers. */
export const workflowRunsProjection = {
  key: 'workflowRuns',
  stateVersion: 2,
  stateSchema: viewSchema,
  init: () => INITIAL,
  apply: (state: WorkflowRunsProjection, event: SessionEvent): WorkflowRunsProjection => {
    switch (event.type) {
      case 'tool-workflow/run-start':
        return {
          runs: [...state.runs, {
            runId: event.data.runId,
            name: event.data.name,
            status: 'running',
            startedAt: event.time,
            plannedPhases: [],
            members: [],
          }],
        }
      case 'tool-workflow/phases-planned':
        return updateRun(state, event.data.runId, run => ({
          ...run,
          plannedPhases: [...event.data.phases],
        }))
      case 'tool-workflow/agent-start':
        return updateRun(state, event.data.runId, run => ({
          ...run,
          members: [...run.members, {
            seq: event.data.seq,
            label: event.data.label,
            phase: event.data.phase ?? null,
            childId: event.data.childId,
            status: 'running',
            startedAt: event.time,
          }],
        }))
      case 'tool-workflow/agent-end':
        return updateRun(state, event.data.runId, (run) => {
          if (!run.members.some(member => member.seq === event.data.seq)) return run
          return {
            ...run,
            members: run.members.map(member => member.seq === event.data.seq
              ? { ...member, status: memberStatus(event.data.outcome), endedAt: event.time }
              : member),
          }
        })
      case 'tool-workflow/run-end':
        return updateRun(state, event.data.runId, run => ({
          ...run,
          status: runStatus(event.data.stopReason),
          endedAt: event.time,
        }))
      default:
        return state
    }
  },
  wire: { viewSchema, view: state => state, summary: false },
} satisfies ProjectionDefinition<'workflowRuns', WorkflowRunsProjection>
