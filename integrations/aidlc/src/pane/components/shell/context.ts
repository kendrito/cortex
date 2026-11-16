/**
 * What every pane component can reach without props: stable commands only (they never change identity
 * for the life of a pane), so a memoised row re-renders only when its own view slice changes (D.1).
 * Data travels as props from the view model.
 */

import { createContext, useContext } from 'react'
import type { PaneActions, PaneInput } from '../../../contract/index.js'
import type { PaneUi } from '../../model/index.js'
import type { NowActId } from './actions.js'

export interface PaneCommands {
  actions: PaneActions
  /**
   * Merges a patch into the pane's interface state (selection, open lane, layer, filters, ...). The change is
   * drawn in the pane's next render, one per animation frame (MASTER-PLAN D.1), so it may wait for the next
   * frame. `now` draws it at once instead (a sync re-render before the paint): only for a layout effect that
   * corrects the first paint of what it mounts (a measured size, a restored choice), as the mockup measures
   * and restores synchronously. Resize observers, timers, promises and clicks never pass it.
   */
  setUi(patch: Partial<PaneUi> | ((ui: PaneUi) => Partial<PaneUi>), now?: boolean): void
  /** Opens a target the way the mockup's `open()` does: "task:41", "agent:d1", "orch", "req:REQ-001", "reqs", "log", "mod:poly", "modlist:poly", "unit:92", "inflight", "group:complete". */
  open(target: string): void
  /** Runs a Now card or strip action by its mockup `data-act` name or contract id. */
  act(id: NowActId, extra?: { note?: string; approval?: string | null; path?: string | null; label?: string }): void
  /** The pane's one toast: confirms the person's own action (FINAL-DESIGN 5.4), 3 s. */
  toast(message: string): void
  /** The latest input (read inside handlers only, never in render). */
  input(): PaneInput
  /** The latest interface state (read inside handlers only). */
  ui(): PaneUi
  /** Clock for elapsed times: the scripted clock in the harness, Date.now() in the app. */
  now(): number
}

export const PaneCommandsContext = createContext<PaneCommands | null>(null)

/**
 * The "Request changes" note as typed, held by the pane (one per pane, stable): it outlives the note box,
 * so a send the host refused, a box closed by a view switch and the other layout all find the text again.
 * Null outside a pane (a component rendered alone keeps the text itself).
 */
export interface NoteDraft { current: string }
export const NoteDraftContext = createContext<NoteDraft | null>(null)

export function usePane(): PaneCommands {
  const c = useContext(PaneCommandsContext)
  if (!c) throw new Error('usePane() outside <Pane>')
  return c
}
