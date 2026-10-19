/**
 * Reveal the Workflows tab once, when a Session's first workflow run appears.
 *
 * The run monitor lives behind the right Sidebar's guide, so a user who starts a
 * workflow would otherwise see nothing until they open the tab. This opener
 * reads the on-screen Session's durable `workflowRuns` projection and opens the
 * page on the first empty-to-non-empty transition. It is deliberately
 * one-shot and non-hostile:
 *
 * - once per Session per page load, never once per run;
 * - never when a page of this kind is already open (no duplicate, no refocus);
 * - never again after the user closes the page the opener revealed;
 * - never for a Session whose projection already listed runs when first
 *   observed, so a returning user does not get the panel on every visit.
 *
 * @module @cortex/client-ui-workflow-run/auto-open
 */

import type { ObservableSnapshot } from '@cortex/client-store'
import type { SidebarRightOpenTab } from '@cortex/client-ui-sidebar-right/client'
import type { SessionId } from '@cortex/session/types'
import type { WorkflowRunsProjection } from '@cortex/tool-workflow/types'

/** The projection face the Host carries for one Session's `workflowRuns` value. */
type WorkflowRunsFace = ObservableSnapshot<WorkflowRunsProjection | undefined>

/** What the opener reads from one live Session binding. */
export interface WorkflowsAutoOpenBinding {
  readonly session: {
    /** Key-addressed projection faces; the opener reads only `workflowRuns`. */
    readonly projections: { faceOf(key: string): ObservableSnapshot<unknown> }
  }
}

/** What the opener reads from one Session's reference counts. */
export interface WorkflowsAutoOpenRetention {
  readonly referenceCount: number
}

/** Dependencies of the first-run page opener; every field is an apply-world face. */
export interface WorkflowsAutoOpenDeps {
  /** Page kind the opener reveals. */
  readonly kind: string
  /** Session currently on screen. */
  readonly mounted: ObservableSnapshot<SessionId | undefined>
  /** Open page metadata across adopted Sessions. */
  readonly openTabs: ObservableSnapshot<readonly SidebarRightOpenTab[]>
  /** Live Session binding while one is retained, for its projection faces. */
  readonly bindingOf: (sessionId: SessionId) => WorkflowsAutoOpenBinding | undefined
  /** A Session's reference counts; a live reference precedes its binding. */
  readonly retainInfo: (sessionId: SessionId) => ObservableSnapshot<WorkflowsAutoOpenRetention>
  /** Open the page kind for the on-screen Session. */
  readonly open: () => void
}

/**
 * Start watching the on-screen Session for its first workflow run.
 * @param deps - on-screen Session, binding retention, open-page metadata, and the reveal action.
 * @returns disposal that stops the mounted watch and every pending subscription.
 */
export function watchFirstWorkflowRun(deps: WorkflowsAutoOpenDeps): () => void {
  /** Sessions whose one reveal decision is final for this page load. */
  const settled = new Set<SessionId>()
  let stopSession: (() => void) | undefined

  const watchSession = (sessionId: SessionId): (() => void) => {
    if (settled.has(sessionId)) return () => {}
    /** Whether a defined projection has already been seen with no runs yet. */
    let liveEmpty = false
    /** Live subscriptions for this watch; settling or leaving the screen drains them. */
    const subscriptions: (() => void)[] = []
    const stop = (): void => {
      for (const unsubscribe of subscriptions.splice(0)) unsubscribe()
    }
    const observe = (projection: WorkflowRunsProjection | undefined): void => {
      // No value yet: the Host has not carried this key. The first defined
      // value is the baseline, and runs in it are history, not new work.
      if (projection === undefined) return
      if (projection.runs.length === 0) {
        liveEmpty = true
        return
      }
      stop()
      settled.add(sessionId)
      if (!liveEmpty) return
      if (deps.openTabs.getSnapshot().some(tab => tab.sessionId === sessionId && tab.kind === deps.kind)) return
      deps.open()
    }
    const attach = (binding: WorkflowsAutoOpenBinding): void => {
      const face = binding.session.projections.faceOf('workflowRuns') as WorkflowRunsFace
      subscriptions.push(face.subscribe(() => { observe(face.getSnapshot()) }))
      observe(face.getSnapshot())
    }
    const waitForBinding = (): void => {
      const retention = deps.retainInfo(sessionId)
      const onRetained = (): void => {
        if (retention.getSnapshot().referenceCount === 0) return
        const arrived = deps.bindingOf(sessionId)
        /* v8 ignore next -- a positive reference count accompanies a live binding. */
        if (arrived === undefined) return
        // The retention subscription is no longer needed once the binding exists.
        stop()
        attach(arrived)
      }
      subscriptions.push(retention.subscribe(onRetained))
      onRetained()
    }
    const binding = deps.bindingOf(sessionId)
    if (binding !== undefined) attach(binding)
    else waitForBinding()
    return stop
  }

  const selectMounted = (): void => {
    if (stopSession !== undefined) {
      stopSession()
      stopSession = undefined
    }
    const sessionId = deps.mounted.getSnapshot()
    if (sessionId !== undefined) stopSession = watchSession(sessionId)
  }
  const unsubscribeMounted = deps.mounted.subscribe(selectMounted)
  selectMounted()
  return () => {
    unsubscribeMounted()
    if (stopSession !== undefined) {
      stopSession()
      stopSession = undefined
    }
  }
}
