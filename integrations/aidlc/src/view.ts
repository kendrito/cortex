/** Browser-safe shapes shared by both halves: what the `aidlc` projection shows and what a dry run plans. */

/** What the browser sees of a session's `aidlc` projection. */
export interface AidlcView { active: boolean; started: boolean }

export function readView(value: unknown): AidlcView {
  const v = (value ?? {}) as Partial<AidlcView>
  return { active: v.active === true, started: v.started === true }
}

export interface PlannedFile { action: string; path: string }
export interface InitPlan { files: PlannedFile[]; counts: Record<string, number>; groups: { dir: string; count: number }[] }
