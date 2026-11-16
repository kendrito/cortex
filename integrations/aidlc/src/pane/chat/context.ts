/**
 * How the pane hands the mini chat its host and its state (requests/A21.md item 1: the A08a owner adds
 * these lines to `Pane.tsx`). The pane calls `useMiniChat` once, passes `chatState`/`onSqueeze` to the
 * full-screen layout and `sheetMin` to the docked sheet, and provides `context`; the `MiniChat` region
 * reads it. This takes over A08a's `useRightChat` (requests/A08a.md items 13 and 17).
 *
 * One commit per frame (MASTER-PLAN D.1): the pane reads the chat's state through its update gate
 * (`gated.ts`). FullShell reports a squeeze from its fit pass, a layout effect; through the gate that
 * report is drawn in the next frame's render, as `useRightChat` did with `useFrameState`, never as a
 * synchronous second commit.
 */

import { createContext, useContext, useLayoutEffect, useMemo } from 'react'
import type { DevChatHost } from '../dev/props.js'
import type { FitRightState } from '../motion/fit.js'
import type { FrameGate } from '../motion/gate.js'
import { devChatHost } from './dev-host.js'
import { useGated } from './gated.js'
import { MiniChatUi } from './state.js'
import type { MiniChatHost } from './types.js'

export interface MiniChatContextValue {
  /** Null while no conversation is connected: the chat draws its header and an empty list. */
  host: MiniChatHost | null
  ui: MiniChatUi
  sessionId: string
}

export const MiniChatContext = createContext<MiniChatContextValue | null>(null)

const FALLBACK: MiniChatContextValue = { host: null, ui: new MiniChatUi(''), sessionId: '' }

/** The mini chat's host and state inside the pane (a chat rendered outside a pane gets an empty fallback). */
export function useMiniChatContext(): MiniChatContextValue {
  return useContext(MiniChatContext) ?? FALLBACK
}

export interface MiniChatWiring {
  /** The right column's yield state for `FullShell`/`FullLayout` (stable while its values do not change). */
  chatState: FitRightState
  /** FullShell's squeeze report (stable). */
  onSqueeze: (squeezed: boolean, clearForce: boolean) => void
  /** The full-screen chat splitter collapses or opens the chat as the person (stable). */
  onChatMin: (min: boolean) => void
  /** The narrow full-screen sheet is its 46 px bar. */
  sheetMin: boolean
  /** The value for `MiniChatContext.Provider` (stable while the host and the session do not change). */
  context: MiniChatContextValue
}

export interface MiniChatOptions {
  /** The pane's update gate (`engine.gate`): `Pane.tsx` creates its engine itself, outside its motion context. */
  gate: FrameGate
  /** The foreground session (`input.session.id`). */
  sessionId: string
  /** The app's host (A20, `LiveChatHost`, `PaneProps.chat`). */
  chat?: MiniChatHost | null
  /** The harness's chat fixture (`dev?.chat`), adapted when no `chat` is given. */
  devChat?: DevChatHost | null
  /** The pane's own "drawn" state (`!hidden` in `Pane.tsx`); default true. */
  visible?: boolean
}

/**
 * The pane's mini chat wiring. The pane re-renders only when `chatState` or `sheetMin` change, in the
 * gate's render of the frame.
 */
export function useMiniChat({ gate, sessionId, chat, devChat, visible = true }: MiniChatOptions): MiniChatWiring {
  const ui = useMemo(() => new MiniChatUi(sessionId), [])   // one per pane; the session follows below
  // the foreground session switched: its own remembered collapse and held draft, adopted in this render
  // (no listener runs) so the first layout of the new session already reads them
  ui.setSession(sessionId, false)
  // a hidden pane draws nothing new; the chat's render in this same pass reads it, and after the commit
  // that shows the pane again the chat catches up on what it missed (through the gate)
  ui.setVisible(visible)
  useLayoutEffect(() => { if (visible) ui.resume() }, [ui, visible])
  // after every commit of the pane (no deps; its children's layout effects, a mounted chat's included, ran
  // first): a commit drawn without a mini chat ends the pane's start, so the run dot of the start
  // (`MiniChatUi.takeStart`) never lights for messages the person read beside the docked pane
  useLayoutEffect(() => { ui.paneDrawn() })
  const host = useMemo<MiniChatHost | null>(() => chat ?? (devChat ? devChatHost(devChat) : null), [chat, devChat])
  const pane = useGated(gate, ui.subscribe, ui.pane, [ui, sessionId])
  const context = useMemo<MiniChatContextValue>(() => ({ host, ui, sessionId }), [host, ui, sessionId])
  return { chatState: pane.chatState, onSqueeze: ui.squeeze, onChatMin: ui.setWideMin, sheetMin: pane.sheetMin, context }
}
