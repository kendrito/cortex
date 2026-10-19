import { describe, expect, it } from 'vitest'
import { Context } from '@cortex/cordis'
import SessionStore, {
  SESSION_FORMAT_VERSION, SessionId, SessionSeq,
} from '@cortex/session'
import type { SessionEvent, SessionHeader } from '@cortex/session'
import SessionProjectionRegistry from '@cortex/session-projection'
import { WorkflowRunId } from '@cortex/workflow/types'
import { workflowRunsProjection } from '../src/projection.ts'
import type { WorkflowRunsProjection } from '../src/types.ts'

const header: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: SessionId('workflow-runs-parent'),
  createdAt: 0,
  isSeeded: false,
}

/** Fold one event list through the pure definition, as the registry does for a log. */
function fold(events: readonly SessionEvent[]): WorkflowRunsProjection {
  let state = workflowRunsProjection.init()
  for (const event of events) state = workflowRunsProjection.apply(state, event)
  return state
}

type RunStart = SessionEvent<'tool-workflow/run-start'>
type PhasesPlanned = SessionEvent<'tool-workflow/phases-planned'>
type AgentStart = SessionEvent<'tool-workflow/agent-start'>
type AgentEnd = SessionEvent<'tool-workflow/agent-end'>
type RunEnd = SessionEvent<'tool-workflow/run-end'>

const RUN = WorkflowRunId('audit')
const OTHER_RUN = WorkflowRunId('other')
const CHILD_A = SessionId('child-a')
const CHILD_B = SessionId('child-b')

const runStart = (seq: number, time: number, runId = RUN, name = 'audit'): RunStart => ({
  type: 'tool-workflow/run-start', seq: SessionSeq(seq), time, data: { runId, name },
})
const phasesPlanned = (seq: number, time: number, phases: readonly string[], runId = RUN): PhasesPlanned => ({
  type: 'tool-workflow/phases-planned', seq: SessionSeq(seq), time, data: { runId, phases },
})
const agentStart = (
  seq: number,
  time: number,
  member: { seq?: number; label?: string; phase?: string; childId?: SessionId; runId?: typeof RUN } = {},
): AgentStart => ({
  type: 'tool-workflow/agent-start',
  seq: SessionSeq(seq),
  time,
  data: {
    runId: member.runId ?? RUN,
    seq: member.seq ?? 1,
    label: member.label ?? 'Scan',
    ...member.phase === undefined ? {} : { phase: member.phase },
    childId: member.childId ?? CHILD_A,
  },
})
const agentEnd = (seq: number, time: number, memberSeq: number, outcome: 'completed' | 'failed' | 'cancelled', runId = RUN): AgentEnd => ({
  type: 'tool-workflow/agent-end', seq: SessionSeq(seq), time, data: { runId, seq: memberSeq, outcome },
})
const runEnd = (seq: number, time: number, stopReason: 'completed' | 'error' | 'cancelled', runId = RUN): RunEnd => ({
  type: 'tool-workflow/run-end', seq: SessionSeq(seq), time, data: { runId, stopReason },
})

describe('workflowRuns projection', () => {
  it('folds a complete run into statuses, phases, and durable durations', () => {
    const view = fold([
      runStart(1, 1_000),
      phasesPlanned(2, 1_100, ['Recon', 'Implement']),
      agentStart(3, 1_500, { seq: 1, label: 'Scan routes', phase: '', childId: CHILD_A }),
      agentStart(4, 1_700, { seq: 2, label: 'Scan handlers', childId: CHILD_B }),
      agentEnd(5, 2_500, 1, 'completed'),
      agentEnd(6, 3_000, 2, 'failed'),
      runEnd(7, 3_500, 'error'),
    ])
    expect(view.runs).toEqual([{
      runId: RUN,
      name: 'audit',
      status: 'failed',
      startedAt: 1_000,
      endedAt: 3_500,
      plannedPhases: ['Recon', 'Implement'],
      members: [
        {
          seq: 1,
          label: 'Scan routes',
          phase: '',
          childId: CHILD_A,
          status: 'completed',
          startedAt: 1_500,
          endedAt: 2_500,
        },
        {
          seq: 2,
          label: 'Scan handlers',
          phase: null,
          childId: CHILD_B,
          status: 'failed',
          startedAt: 1_700,
          endedAt: 3_000,
        },
      ],
    }])
    expect(workflowRunsProjection.wire.viewSchema.parse(JSON.parse(JSON.stringify(view)))).toEqual(view)
  })

  it('keeps the declared plan in order before any member starts and defaults to an empty plan', () => {
    const view = fold([
      runStart(1, 1_000),
      phasesPlanned(2, 1_100, ['Recon', 'Implement', 'Verify']),
      runStart(3, 2_000, OTHER_RUN, 'plain'),
    ])
    expect(view.runs[0]?.plannedPhases).toEqual(['Recon', 'Implement', 'Verify'])
    expect(view.runs[0]?.members).toEqual([])
    expect(view.runs[1]?.plannedPhases).toEqual([])
    expect(workflowRunsProjection.stateVersion).toBe(2)
  })

  it('ignores a plan for an unknown run', () => {
    const state = fold([runStart(1, 1_000)])
    expect(workflowRunsProjection.apply(state, phasesPlanned(2, 1_100, ['Recon'], OTHER_RUN))).toBe(state)
  })

  it('keeps an open run and its members running without an end record', () => {
    const view = fold([
      runStart(1, 1_000),
      agentStart(2, 1_200, { label: 'Scan' }),
    ])
    expect(view.runs[0]).toMatchObject({
      runId: RUN,
      status: 'running',
      startedAt: 1_000,
      members: [{ seq: 1, phase: null, status: 'running', startedAt: 1_200 }],
    })
    expect(view.runs[0]?.endedAt).toBeUndefined()
    expect(view.runs[0]?.members[0]?.endedAt).toBeUndefined()
  })

  it('maps cancelled outcomes and cancelled stops onto the cancelled status', () => {
    const view = fold([
      runStart(1, 1_000),
      agentStart(2, 1_100),
      agentEnd(3, 1_200, 1, 'cancelled'),
      runEnd(4, 1_300, 'cancelled'),
    ])
    expect(view.runs[0]?.status).toBe('cancelled')
    expect(view.runs[0]?.members[0]?.status).toBe('cancelled')
  })

  it('maps a completed stop and member outcome onto completed', () => {
    const view = fold([
      runStart(1, 1_000),
      agentStart(2, 1_100),
      agentEnd(3, 1_200, 1, 'completed'),
      runEnd(4, 1_300, 'completed'),
    ])
    expect(view.runs[0]?.status).toBe('completed')
    expect(view.runs[0]?.members[0]?.status).toBe('completed')
  })

  it('records independent runs in start order', () => {
    const view = fold([
      runStart(1, 1_000, RUN, 'first'),
      runStart(2, 2_000, OTHER_RUN, 'second'),
      runEnd(3, 3_000, 'completed', RUN),
    ])
    expect(view.runs.map(run => [run.name, run.status])).toEqual([
      ['first', 'completed'],
      ['second', 'running'],
    ])
  })

  it('returns the same state for unrelated events, unknown runs, and unmatched member endings', () => {
    const state = fold([runStart(1, 1_000), agentStart(2, 1_100)])
    const unrelated = { type: 'turn/start', seq: SessionSeq(3), time: 1_200, data: { turn: 1 } } as const satisfies SessionEvent
    expect(workflowRunsProjection.apply(state, unrelated)).toBe(state)
    expect(workflowRunsProjection.apply(state, agentEnd(3, 1_200, 1, 'completed', OTHER_RUN))).toBe(state)
    expect(workflowRunsProjection.apply(state, agentEnd(3, 1_200, 2, 'completed'))).toBe(state)
    expect(workflowRunsProjection.apply(state, runEnd(3, 1_200, 'completed', OTHER_RUN))).toBe(state)
  })

  it('serves the projection through the registry and preserves record order', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      ctx.sessionProjections.register(workflowRunsProjection)
      const session = ctx.sessions.create(header.id)
      const run = WorkflowRunId('live')
      session.append('tool-workflow/run-start', { runId: run, name: 'live' })
      session.append('tool-workflow/phases-planned', { runId: run, phases: ['Recon', 'Verify'] })
      session.append('tool-workflow/agent-start', {
        runId: run, seq: 1, label: 'One', childId: SessionId('one'),
      })
      session.append('tool-workflow/agent-start', {
        runId: run, seq: 2, label: 'Two', childId: SessionId('two'),
      })
      session.append('tool-workflow/agent-end', { runId: run, seq: 1, outcome: 'completed' })
      expect(ctx.sessionProjections.snapshot(session).values.workflowRuns).toMatchObject({
        runs: [{
          runId: run,
          name: 'live',
          status: 'running',
          plannedPhases: ['Recon', 'Verify'],
          members: [
            { seq: 1, label: 'One', status: 'completed' },
            { seq: 2, label: 'Two', status: 'running' },
          ],
        }],
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
