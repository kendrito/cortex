// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@cortex/session/types'
import { makeTranslate } from '@cortex/client-test-runtime'
import type { WorkflowRunsProjection } from '@cortex/tool-workflow/types'
import { dictionary } from '../src/client/locales.ts'
import { WorkflowsSidebar, type WorkflowsSidebarProps } from '../src/client/WorkflowsSidebar.tsx'
import {
  buildRunViews, displayStatus, durationOf, formatDuration, groupPhases, hasLiveWorkflowJob, summarizeCounts,
  type WorkflowJobRow,
} from '../src/client/workflows-view.ts'

afterEach(cleanup)

const PARENT_ID = 'parent' as SessionId
const t = makeTranslate(dictionary)

function projection(runs: WorkflowRunsProjection['runs']): WorkflowRunsProjection {
  return { runs }
}

const run = (overrides: Partial<WorkflowRunsProjection['runs'][number]> = {}): WorkflowRunsProjection['runs'][number] => ({
  runId: 'run-1' as never,
  name: 'audit',
  status: 'running',
  startedAt: 1_000,
  plannedPhases: [],
  members: [],
  ...overrides,
})

const member = (
  overrides: Partial<WorkflowRunsProjection['runs'][number]['members'][number]> = {},
): WorkflowRunsProjection['runs'][number]['members'][number] => ({
  seq: 1,
  label: 'Scan routes',
  phase: null,
  childId: 'child-1' as SessionId,
  status: 'running',
  startedAt: 1_500,
  ...overrides,
})

describe('workflows view derivation', () => {
  it('treats only running or stopping workflow jobs as background liveness', () => {
    expect(hasLiveWorkflowJob(undefined)).toBe(false)
    expect(hasLiveWorkflowJob([{ kind: 'workflow', status: 'running' }])).toBe(true)
    expect(hasLiveWorkflowJob([{ kind: 'workflow', status: 'stopping' }])).toBe(true)
    expect(hasLiveWorkflowJob([{ kind: 'workflow', status: 'completed' }, { kind: 'bash', status: 'running' }])).toBe(false)
  })

  it('settles durable running statuses against the Session run state', () => {
    expect(displayStatus('running', true)).toBe('running')
    expect(displayStatus('running', false)).toBe('interrupted')
    expect(displayStatus('completed', false)).toBe('completed')
    expect(displayStatus('failed', true)).toBe('failed')
    expect(displayStatus('cancelled', true)).toBe('cancelled')
  })

  it('measures settled and live durations without negative values', () => {
    expect(durationOf(1_000, 2_500, 9_999)).toBe(1_500)
    expect(durationOf(1_000, undefined, 2_500)).toBe(1_500)
    expect(durationOf(2_000, 1_000, 3_000)).toBe(0)
  })

  it('counts statuses in display order and drops zero entries', () => {
    const views = buildRunViews(projection([run({
      members: [
        member({ seq: 1, status: 'completed' }),
        member({ seq: 2, status: 'running' }),
        member({ seq: 3, status: 'failed' }),
        member({ seq: 4, status: 'cancelled' }),
      ],
    })]), true, 2_000)
    expect(views[0]?.counts).toEqual([
      { status: 'running', count: 1 },
      { status: 'failed', count: 1 },
      { status: 'cancelled', count: 1 },
      { status: 'completed', count: 1 },
    ])
    expect(summarizeCounts([])).toEqual([])
  })

  it('groups phases in first-start order and preserves absent versus empty identity', () => {
    const groups = groupPhases(buildRunViews(projection([run({
      members: [
        member({ seq: 1, phase: '' }),
        member({ seq: 2, phase: null }),
        member({ seq: 3, phase: '' }),
      ],
    })]), true, 2_000)[0]?.members ?? [])
    expect(groups.map(group => [group.key, group.phase, group.members.length])).toEqual([
      ['value:0:', '', 2],
      ['missing', null, 1],
    ])
  })

  it('returns no runs for an absent projection', () => {
    expect(buildRunViews(undefined, true, 2_000)).toEqual([])
  })

  it('orders declared phases first, appends later phases, and keeps undeclared ones working', () => {
    const [view] = buildRunViews(projection([run({
      plannedPhases: ['Recon', 'Implement', 'Verify'],
      members: [
        member({ seq: 1, phase: 'Implement' }),
        member({ seq: 2, phase: 'Verify' }),
        member({ seq: 3, phase: 'Hotfix' }),
        member({ seq: 4, phase: null }),
      ],
    })]), true, 2_000)
    expect(view?.phases.map(phase => [phase.phase, phase.planned, phase.pending, phase.members.length])).toEqual([
      ['Recon', true, true, 0],
      ['Implement', true, false, 1],
      ['Verify', true, false, 1],
      ['Hotfix', false, false, 1],
      [null, false, false, 1],
    ])
  })

  it('keeps one group per exact identity when a restored plan repeats a title', () => {
    const [view] = buildRunViews(projection([run({ plannedPhases: ['Recon', 'Recon'] })]), true, 2_000)
    expect(view?.phases.map(phase => [phase.key, phase.phase])).toEqual([['value:5:Recon', 'Recon']])
  })

  it('marks only live runs of a live Session active and interrupts stale ones', () => {
    const live = buildRunViews(projection([run()]), true, 2_000)[0]!
    expect(live.active).toBe(true)
    expect(live.status).toBe('running')
    expect(live.members).toEqual([])
    const stale = buildRunViews(projection([run({
      members: [member()],
    })]), false, 2_000)[0]!
    expect(stale.active).toBe(false)
    expect(stale.status).toBe('interrupted')
    expect(stale.members[0]).toMatchObject({
      status: 'interrupted',
      running: false,
      durationMs: 500,
    })
  })

  it('formats seconds, minutes, and hours with the namespace copy', () => {
    expect(formatDuration(8_000, t)).toBe('8s')
    expect(formatDuration(64_000, t)).toBe('1m 4s')
    expect(formatDuration(3_840_000, t)).toBe('1h 4m')
  })
})

/** Panel-standard fixture props shared with the Conversation-node spec. */
function sidebarProps(
  projectionValue: WorkflowRunsProjection | undefined,
  sessionRunning = true,
  jobRows: readonly WorkflowJobRow[] | undefined = undefined,
  watchRows: WorkflowsSidebarProps['watchRows'] = () => () => {},
): WorkflowsSidebarProps {
  const statuses = new Map([[PARENT_ID, {
    running: sessionRunning, pendingInteraction: undefined, completionUnread: false,
  }]])
  return {
    sessionId: PARENT_ID,
    useProjection: (key: string) => key === 'workflowRuns' ? projectionValue : undefined,
    useSessionStatus: selector => selector(statuses),
    useSessions: selector => selector({
      ids: [PARENT_ID], byId: {}, phase: 'ready' as const, projectionsBySession: {},
    }),
    useSessionRetainInfo: () => undefined,
    useSession: () => { throw new Error('unused') },
    usePanelInfo: () => { throw new Error('unused') },
    useResource: () => { throw new Error('unused') },
    useWorkspaces: () => { throw new Error('unused') },
    useConversation: () => { throw new Error('unused') },
    useChat: () => { throw new Error('unused') },
    useTrajectory: () => { throw new Error('unused') },
    useInput: () => { throw new Error('unused') },
    inputActions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 0 }) } as never,
    useTabInfo: () => { throw new Error('unused') },
    useJobs: selector => selector(jobRows === undefined ? undefined : { rows: { [PARENT_ID]: jobRows } }),
    watchRows,
    t,
  }
}

describe('WorkflowsSidebar', () => {
  it('shows the empty state when the Session has no workflow runs', () => {
    render(<WorkflowsSidebar {...sidebarProps(undefined)} />)
    expect(screen.getByText('No workflows in this session')).toBeTruthy()
    expect(screen.getByText('No runs')).toBeTruthy()
  })

  it('renders the newest run first with phases, agent tasks, statuses, and durations', () => {
    const runs = [
      run({
        runId: 'older' as never,
        name: 'older audit',
        status: 'completed',
        startedAt: 1_000,
        endedAt: 2_000,
        members: [member({ seq: 1, status: 'completed', startedAt: 1_000, endedAt: 2_000 })],
      }),
      run({
        runId: 'newer' as never,
        name: 'live audit',
        startedAt: 10_000,
        members: [
          member({ seq: 1, label: 'Scan routes', phase: 'Research', startedAt: 10_000 }),
          member({ seq: 2, label: 'Scan handlers', phase: 'Research', startedAt: 11_000 }),
        ],
      }),
    ]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
    const runButtons = screen.getAllByRole('button', { name: /^Inspect workflow run / })
    expect(runButtons.map(button => button.textContent)).toEqual([
      expect.stringContaining('live audit'),
      expect.stringContaining('older audit'),
    ])
    expect(runButtons[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('1 running')).toBeTruthy()
    expect(screen.getByText('Research')).toBeTruthy()
    expect(screen.getByText('Scan routes')).toBeTruthy()
    expect(screen.getByText('Scan handlers')).toBeTruthy()
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
  })

  it('selects another run from the list and falls back to the active run', () => {
    const runs = [
      run({ runId: 'first' as never, name: 'first', status: 'completed', startedAt: 1_000, endedAt: 2_000 }),
      run({ runId: 'second' as never, name: 'second', startedAt: 10_000, members: [member()] }),
    ]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
    const buttons = screen.getAllByRole('button', { name: /^Inspect workflow run / })
    fireEvent.click(buttons[1]!)
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getAllByText('first').length).toBeGreaterThan(0)
    expect(screen.getByText('No members started')).toBeTruthy()
  })

  it('renders an interrupted run when the Session is no longer running', () => {
    const runs = [run({ members: [member()] })]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs), false)} />)
    expect(screen.getAllByText('Interrupted').length).toBeGreaterThan(0)
    expect(screen.queryByText('Running')).toBeNull()
  })

  it('keeps a background run live while its workflow job runs after the turn ended', () => {
    const runs = [run({ members: [member()] })]
    const watchRows = vi.fn(() => () => {})
    render(<WorkflowsSidebar {...sidebarProps(projection(runs), false, [{ kind: 'workflow', status: 'running' }], watchRows)} />)
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
    expect(screen.queryByText('Interrupted')).toBeNull()
    expect(watchRows).toHaveBeenCalledWith(PARENT_ID)
  })

  it('renders the singular agent count and a completed run with one member', () => {
    const runs = [run({
      status: 'completed', startedAt: 1_000, endedAt: 2_000,
      members: [member({ status: 'completed', startedAt: 1_000, endedAt: 2_000 })],
    })]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs), false)} />)
    expect(screen.getAllByText('1 agent').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0)
  })

  it('keeps an unsettled run active when the Session status is still unknown', () => {
    const props = sidebarProps(projection([run({ members: [member()] })]))
    props.useSessionStatus = selector => selector(new Map())
    render(<WorkflowsSidebar {...props} />)
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0)
  })

  it('renders failed and cancelled agents and names the absent and empty phases', () => {
    const runs = [run({
      members: [
        member({ seq: 1, status: 'failed', phase: null }),
        member({ seq: 2, status: 'cancelled', phase: '' }),
      ],
    })]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
    expect(document.querySelector('[data-member-status="failed"]')).toBeTruthy()
    expect(document.querySelector('[data-member-status="cancelled"]')).toBeTruthy()
    expect(screen.getByText('Unphased')).toBeTruthy()
    expect(screen.getByText('Empty phase name')).toBeTruthy()
  })

  it('shows every declared phase immediately, in order, as pending sections', () => {
    const runs = [run({ plannedPhases: ['Recon', 'Implement', 'Verify'] })]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
    const phaseHeaders = [...document.querySelectorAll('[data-workflow-phase]')]
      .map(section => section.textContent)
    expect(phaseHeaders).toEqual([
      expect.stringContaining('Recon'),
      expect.stringContaining('Implement'),
      expect.stringContaining('Verify'),
    ])
    expect(screen.getAllByText('Pending')).toHaveLength(3)
    expect(screen.queryByText('No members started')).toBeNull()
  })

  it('keeps plan order and replaces a pending count as that phase starts members', () => {
    const runs = [run({
      plannedPhases: ['Recon', 'Implement'],
      members: [member({ seq: 1, label: 'Scan routes', phase: 'Recon' })],
    })]
    render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
    const sections = [...document.querySelectorAll('[data-workflow-phase]')]
    expect(sections[0]?.textContent).toContain('Recon')
    expect(sections[0]?.textContent).toContain('1 agent')
    expect(sections[0]?.hasAttribute('data-phase-pending')).toBe(false)
    expect(sections[1]?.textContent).toContain('Implement')
    expect(sections[1]?.textContent).toContain('Pending')
    expect(sections[1]?.hasAttribute('data-phase-pending')).toBe(true)
  })

  it('ticks live elapsed time once per second while a run is active', () => {
    vi.useFakeTimers()
    vi.setSystemTime(5_000)
    try {
      const runs = [run({ startedAt: 1_000, members: [member({ startedAt: 1_000 })] })]
      render(<WorkflowsSidebar {...sidebarProps(projection(runs))} />)
      expect(screen.getAllByText('Elapsed 4s').length).toBeGreaterThan(0)
      act(() => {
        vi.setSystemTime(7_000)
        vi.advanceTimersByTime(1_000)
      })
      expect(screen.getAllByText('Elapsed 7s').length).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('unsubscribes its timer on unmount and while no run is live', () => {
    vi.useFakeTimers()
    try {
      const view = render(<WorkflowsSidebar {...sidebarProps(projection([run({ status: 'completed', startedAt: 1_000, endedAt: 2_000 })]))} />)
      view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
