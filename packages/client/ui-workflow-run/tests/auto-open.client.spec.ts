/**
 * First-run page opener: the Workflows page reveals itself once, when the
 * on-screen Session's durable `workflowRuns` projection turns non-empty, without
 * refocusing an open page, reopening a page the user closed, or popping a page
 * for a Session that already had runs when it was first observed.
 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@cortex/cordis'
import type { ObservableSnapshot } from '@cortex/client-store'
import type { SidebarRightOpenTab } from '@cortex/client-ui-sidebar-right/client'
import type { SessionId } from '@cortex/session/types'
import type { WorkflowRunsProjection } from '@cortex/tool-workflow/types'
import { apply, inject } from '../src/client/index.ts'
import { watchFirstWorkflowRun } from '../src/client/auto-open.ts'
import type { WorkflowsAutoOpenDeps } from '../src/client/auto-open.ts'
import type { WorkflowsSidebarInjected } from '../src/client/WorkflowsSidebar.tsx'

const SESSION = 'session-1' as SessionId
const OTHER_SESSION = 'session-2' as SessionId
const KIND = 'workflows'

/** Synchronous observable source for tests (no frame batching). */
function source<T>(initial: T): ObservableSnapshot<T> & { set(value: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next) => {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

const emptyProjection: WorkflowRunsProjection = { runs: [] }
const oneRun: WorkflowRunsProjection = {
  runs: [{
    runId: 'run-1' as never,
    name: 'audit',
    status: 'running',
    startedAt: 1_000,
    plannedPhases: ['Recon'],
    members: [],
  }],
}

/** One controllable Session binding with its per-key projection faces. */
function bindingFixture(): {
  binding: { session: { projections: { faceOf(key: string): ObservableSnapshot<unknown> } } }
  face: ReturnType<typeof source<WorkflowRunsProjection | undefined>>
} {
  const face = source<WorkflowRunsProjection | undefined>(undefined)
  return {
    face,
    binding: { session: { projections: { faceOf: key => key === 'workflowRuns' ? face : source(undefined) } } },
  }
}

/** The opener's dependencies over controllable sources, with the open action recorded. */
function bench(options: { binding?: boolean; retain?: boolean } = {}) {
  const mounted = source<SessionId | undefined>(undefined)
  const openTabs = source<readonly SidebarRightOpenTab[]>([])
  const retention = source<{ referenceCount: number }>({ referenceCount: options.retain === false ? 0 : 1 })
  const fixture = bindingFixture()
  let live = options.binding === false ? false : (options.retain !== false)
  const open = vi.fn(() => {
    openTabs.set([{ sessionId: SESSION, tabId: 'tab-1' as never, kind: KIND, contentId: 'cortex-page://workflows' }])
  })
  const deps: WorkflowsAutoOpenDeps = {
    kind: KIND,
    mounted,
    openTabs,
    bindingOf: () => live ? fixture.binding : undefined,
    retainInfo: () => retention,
    open,
  }
  const retain = (): void => {
    live = true
    retention.set({ referenceCount: 1 })
  }
  const closePage = (): void => { openTabs.set([]) }
  const dispose = watchFirstWorkflowRun(deps)
  onTestFinished(dispose)
  return { mounted, openTabs, retention, face: fixture.face, open, retain, closePage, dispose }
}

describe('first-run page opener', () => {
  it('reveals the page on the first empty-to-non-empty projection transition', () => {
    const b = bench()
    b.mounted.set(SESSION)
    b.face.set(emptyProjection)
    expect(b.open).not.toHaveBeenCalled()
    b.face.set(oneRun)
    expect(b.open).toHaveBeenCalledExactlyOnceWith()
  })

  it('opens once per Session and never reopens the page the user closed', () => {
    const b = bench()
    b.mounted.set(SESSION)
    b.face.set(emptyProjection)
    b.face.set(oneRun)
    expect(b.open).toHaveBeenCalledTimes(1)
    b.closePage()
    b.face.set({ runs: [...oneRun.runs, ...oneRun.runs] })
    expect(b.open).toHaveBeenCalledTimes(1)
  })

  it('does not refocus when a page of its kind is already open for the Session', () => {
    const b = bench()
    b.mounted.set(SESSION)
    b.face.set(emptyProjection)
    b.openTabs.set([{ sessionId: SESSION, tabId: 'tab-1' as never, kind: KIND, contentId: 'cortex-page://workflows' }])
    b.face.set(oneRun)
    expect(b.open).not.toHaveBeenCalled()
    b.closePage()
    b.face.set({ runs: [...oneRun.runs, ...oneRun.runs] })
    expect(b.open).not.toHaveBeenCalled()
  })

  it('treats runs in the first observed baseline as history', () => {
    const b = bench()
    b.mounted.set(SESSION)
    b.face.set(oneRun)
    expect(b.open).not.toHaveBeenCalled()
    b.face.set({ runs: [...oneRun.runs, ...oneRun.runs] })
    expect(b.open).not.toHaveBeenCalled()
  })

  it('does nothing while the projection key is absent', () => {
    const b = bench()
    b.mounted.set(SESSION)
    expect(b.open).not.toHaveBeenCalled()
    b.face.set(emptyProjection)
    expect(b.open).not.toHaveBeenCalled()
  })

  it('waits for the Session binding before it watches the projection', () => {
    const b = bench({ binding: false, retain: false })
    b.mounted.set(SESSION)
    b.face.set(oneRun)
    expect(b.open).not.toHaveBeenCalled()
    b.face.set(emptyProjection)
    b.retain()
    b.face.set(oneRun)
    expect(b.open).toHaveBeenCalledExactlyOnceWith()
  })
  it('drops a pending binding wait when disposed before the Session is retained', () => {
    const b = bench({ binding: false, retain: false })
    b.mounted.set(SESSION)
    b.dispose()
    b.retain()
    b.face.set(emptyProjection)
    b.face.set(oneRun)
    expect(b.open).not.toHaveBeenCalled()
  })

  it('stays settled once opted out for a Session, even after switching away and back', () => {
    const b = bench()
    b.mounted.set(SESSION)
    b.face.set(emptyProjection)
    b.face.set(oneRun)
    expect(b.open).toHaveBeenCalledTimes(1)
    b.mounted.set(OTHER_SESSION)
    b.mounted.set(SESSION)
    b.face.set({ runs: [...oneRun.runs, ...oneRun.runs] })
    expect(b.open).toHaveBeenCalledTimes(1)
  })

  it('stops watching when disposed, and while no Session is on screen', () => {
    const b = bench()
    expect(b.open).not.toHaveBeenCalled()
    b.dispose()
    b.mounted.set(SESSION)
    b.face.set(emptyProjection)
    b.face.set(oneRun)
    expect(b.open).not.toHaveBeenCalled()
  })
})

describe('browser plugin wiring', () => {
  it('reveals the page through ctx.sidebarRight for the first run and stops on fiber disposal', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const mounted = source<SessionId | undefined>(undefined)
    const openTabs = source<readonly SidebarRightOpenTab[]>([])
    const face = source<unknown>(undefined)
    const retention = source({ referenceCount: 0 })
    const openTab = vi.fn()
    const binding = { session: { projections: { faceOf: () => face } } }
    let retained = false
    ctx.provide('sessions', {
      binding: () => retained ? binding : undefined,
      retainInfo: () => retention,
    } as never)
    ctx.provide('sidebarRight', { mounted, openTabs, openTab } as never)
    ctx.provide('sidebarRightTabs', { register: () => () => {} } as never)
    ctx.provide('slots', {
      inject: (_name: string, factory: () => unknown) => {
        factory()
        return () => {}
      },
      register: () => () => {},
    } as never)
    ctx.provide('locale', { register: () => () => {}, bind: () => () => '' } as never)
    ctx.provide('uiConversation', { events: { register: () => () => {} } } as never)
    ctx.provide('uiWorkspace', {} as never)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    // No retained Session yet: the opener waits on the reference count before
    // it watches a projection face.
    mounted.set(SESSION)
    face.set(emptyProjection)
    expect(openTab).not.toHaveBeenCalled()
    retained = true
    retention.set({ referenceCount: 1 })
    face.set(oneRun)
    expect(openTab).toHaveBeenCalledExactlyOnceWith(KIND)

    await fiber.dispose()
    face.set(emptyProjection)
    face.set({ runs: [...oneRun.runs, ...oneRun.runs] })
    expect(openTab).toHaveBeenCalledTimes(1)
  })

  it('bridges background-job liveness into the sidebar page while a jobs client is composed', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const registrations: { key?: string; inject?: () => WorkflowsSidebarInjected }[] = []
    ctx.provide('sessions', { binding: () => undefined, retainInfo: () => source({ referenceCount: 0 }) } as never)
    ctx.provide('sidebarRight', {
      mounted: source<SessionId | undefined>(undefined), openTabs: source([]), openTab: vi.fn(),
    } as never)
    ctx.provide('sidebarRightTabs', { register: () => () => {} } as never)
    ctx.provide('slots', {
      inject: (_name: string, factory: () => unknown) => {
        factory()
        return () => {}
      },
      register: (options: { key?: string; inject?: () => WorkflowsSidebarInjected }) => {
        registrations.push(options)
        return () => {}
      },
    } as never)
    ctx.provide('locale', { register: () => () => {}, bind: () => () => '' } as never)
    ctx.provide('uiConversation', { events: { register: () => () => {} } } as never)
    ctx.provide('uiWorkspace', {} as never)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const face = registrations.find(entry => entry.key === '@cortex/client-ui-workflow-run/sidebar')?.inject?.()
    if (face === undefined) throw new Error('the sidebar page registered no injected face')
    const changes = vi.fn()
    face.hooks.jobs.subscribe(changes)
    // Without a jobs client the page reads no liveness and watches nothing.
    expect(face.hooks.jobs.getSnapshot()).toBeUndefined()
    expect(() => { face.watchRows(SESSION)() }).not.toThrow()

    const snapshot = { rows: { [SESSION]: [{ kind: 'workflow', status: 'running' }] }, observed: {} }
    const jobsState = source(snapshot)
    const stopRows = vi.fn()
    const watchRows = vi.fn(() => stopRows)
    const withdraw = ctx.provide('jobs', { state: jobsState, watchRows } as never)
    await Promise.resolve()
    expect(face.hooks.jobs.getSnapshot()).toBe(snapshot)
    expect(changes).toHaveBeenCalled()
    face.watchRows(SESSION)()
    expect(watchRows).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(stopRows).toHaveBeenCalledTimes(1)

    // Withdrawing the jobs client detaches the bridge; the page falls back to no liveness.
    await withdraw()
    await vi.waitFor(() => { expect(face.hooks.jobs.getSnapshot()).toBeUndefined() })
  })
})
