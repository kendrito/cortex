/**
 * Open the AIDLC pane once, when the on-screen Session engages AIDLC (FINAL-DESIGN 14 "Mount", MASTER-PLAN
 * A.7): the `aidlc` projection turns active (auto-start or `/aidlc on`), or a campaign is detected. The
 * `watchFirstWorkflowRun` pattern of `ui-workflow-run`, with the same non-hostile rules:
 *
 * - once per Session per page load;
 * - never when the pane is already open for that Session (no duplicate, no refocus);
 * - never again after the person closed the pane it opened (the Session is settled);
 * - never for a Session that was already engaged when first seen (a returning person is not ambushed).
 */

import { normalizeLive } from '../contract/index.js'
import type { AidlcLive } from '../contract/index.js'
import type { Observable, OpenTabRow } from './ctx.js'

/** AIDLC is engaged: active, or a translation or refactor campaign announced and not stopped. */
export function engaged(live: AidlcLive): boolean {
  return live.active || (live.detect !== null && live.detect.kind !== 'general' && !live.detect.stopped)
}

export interface AutoOpenDeps {
  /** The pane's tab kind. */
  readonly kind: string
  /** The Session on screen (`ctx.sidebarRight.mounted`). */
  readonly mounted: Observable<string | undefined>
  /** Open tabs across Sessions (`ctx.sidebarRight.openTabs`). */
  readonly openTabs: Observable<readonly OpenTabRow[]>
  /** The Session's `aidlc` projection face while its binding is live, else undefined. */
  readonly faceOf: (sessionId: string) => Observable<unknown> | undefined
  /** The Session's reference counts; a live reference precedes its binding. */
  readonly retainInfo: (sessionId: string) => Observable<{ readonly referenceCount: number }> | undefined
  /** Open the pane for the on-screen Session. */
  readonly open: () => void
}

/** Start watching; returns the disposer. */
export function watchAidlcEngagement(deps: AutoOpenDeps): () => void {
  const settled = new Set<string>()
  let stopSession: (() => void) | undefined

  const watchSession = (sessionId: string): (() => void) => {
    if (settled.has(sessionId)) return () => undefined
    let sawIdle = false
    const subs: (() => void)[] = []
    const stop = (): void => { for (const u of subs.splice(0)) u() }
    const observe = (value: unknown): void => {
      if (value === undefined) return // not carried yet: the first defined value is the baseline
      if (!engaged(normalizeLive(value))) { sawIdle = true; return }
      stop()
      settled.add(sessionId)
      if (!sawIdle) return
      if (deps.openTabs.getSnapshot().some(t => t.sessionId === sessionId && t.kind === deps.kind)) return
      deps.open()
    }
    const attach = (face: Observable<unknown>): void => {
      subs.push(face.subscribe(() => { observe(face.getSnapshot()) }))
      observe(face.getSnapshot())
    }
    const face = deps.faceOf(sessionId)
    if (face !== undefined) attach(face)
    else {
      const retention = deps.retainInfo(sessionId)
      if (retention !== undefined) {
        const onRetained = (): void => {
          if (retention.getSnapshot().referenceCount === 0) return
          const arrived = deps.faceOf(sessionId)
          if (arrived === undefined) return
          stop()
          attach(arrived)
        }
        subs.push(retention.subscribe(onRetained))
        onRetained()
      }
    }
    return stop
  }

  const select = (): void => {
    stopSession?.()
    stopSession = undefined
    const id = deps.mounted.getSnapshot()
    if (id !== undefined) stopSession = watchSession(id)
  }
  const unsubscribe = deps.mounted.subscribe(select)
  select()
  return () => { unsubscribe(); stopSession?.(); stopSession = undefined }
}
