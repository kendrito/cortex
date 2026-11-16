/**
 * The bridge from the session-standard hooks to the mini chat's host (MASTER-PLAN A.7). The client's pane
 * body (A20) renders it beside `<Pane chat={host} />` with the props its slot registration receives; it
 * draws nothing. Its own re-renders (one per conversation publication, one per input change) stay here:
 * the pane is not re-rendered by them, only the chat, and only when its list changed. Everything is pushed
 * in one call per commit, so the host redraws at most once.
 *
 * It never mounts the conversation factory, never registers file intake and never binds the input shell
 * (no `bindMirror`, no `bindFilePicker`): the main composer keeps all of them.
 */

import { useLayoutEffect } from 'react'
import type { ChatSliceLike, LiveChatHost, PendingSubmissionLike } from './live.js'
import type { InputActionsLike, InputStateLike, SubmitMode } from './send.js'

/** The part of `SessionSnapshot` the bridge reads (structural; only `running` is required). */
export interface SessionLike {
  readonly running: boolean
  readonly sessionId?: string
  readonly openState?: string
  readonly pendingSubmissions?: readonly PendingSubmissionLike[]
  readonly subagent?: { readonly address?: { readonly mode?: string } } | null
}

/** The session-standard props the bridge reads (structural: `@cortex/client-ui-*` types are not imported). */
export interface LiveChatBridgeProps {
  host: LiveChatHost
  /** `useConversation` of the tab body's standard props. */
  useConversation: <S>(select: (c: { readonly views: { get(target: 'chat'): { readonly legacy: ChatSliceLike } | undefined } }) => S) => S
  /** `useSession` of the tab body's standard props. */
  useSession: <S>(select: (s: SessionLike) => S) => S
  /** `useInput` of the tab body's standard props. */
  useInput: <S>(select: (s: InputStateLike) => S) => S
  /** `inputActions` of the tab body's standard props. */
  inputActions: InputActionsLike
  /**
   * The person's busy-Enter setting (`ComposerSubmissionPolicy.busyEnter`), when the composition hands it
   * to the tab body (requests/A21.md item 10). Used only with an input face that takes a mode.
   */
  busyEnter?: SubmitMode | null
}

const NO_PENDING: readonly PendingSubmissionLike[] = []
const selectLegacy = (c: { readonly views: { get(target: 'chat'): { readonly legacy: ChatSliceLike } | undefined } }): ChatSliceLike | undefined => c.views.get('chat')?.legacy
const selectRunning = (s: SessionLike): boolean => s.running
const selectSessionId = (s: SessionLike): string | null => s.sessionId ?? null
const selectOpen = (s: SessionLike): boolean => s.openState === undefined || s.openState === 'open'
const selectPending = (s: SessionLike): readonly PendingSubmissionLike[] => s.pendingSubmissions ?? NO_PENDING
// InputBar: `subagent === null || subagent.address.mode === 'continuable'`
const selectSteerable = (s: SessionLike): boolean => s.subagent == null || s.subagent.address?.mode === 'continuable'
const selectInput = (s: InputStateLike): InputStateLike => s

export function LiveChatBridge({ host, useConversation, useSession, useInput, inputActions, busyEnter }: LiveChatBridgeProps): null {
  const slice = useConversation(selectLegacy)
  const running = useSession(selectRunning)
  const sessionId = useSession(selectSessionId)
  const open = useSession(selectOpen)
  const pending = useSession(selectPending)
  const steeringAvailable = useSession(selectSteerable)
  const state = useInput(selectInput)
  useLayoutEffect(() => {
    host.update({ slice: slice ?? null, running, sessionId, open, pending, steeringAvailable, busyEnter: busyEnter ?? null, input: { state, actions: inputActions } })
  }, [host, slice, running, sessionId, open, pending, steeringAvailable, busyEnter, state, inputActions])
  return null
}
