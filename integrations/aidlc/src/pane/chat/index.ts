/**
 * The mini chat (A21, MASTER-PLAN A.7, FINAL-DESIGN 5.10). Wiring:
 * - shell (A08a): `REGIONS.MiniChat = MiniChat`; `Pane.tsx` calls `useMiniChat({ gate, sessionId:
 *   input.session.id, chat: props.chat, devChat: dev?.chat, visible: !hidden })`, passes
 *   `chatState`/`onSqueeze` to the full-screen layout and `sheetMin` to the docked sheet, and wraps its tree
 *   in `MiniChatContext.Provider value={context}` (requests/A21.md item 1);
 * - client (A20): one `LiveChatHost` per pane body, `<LiveChatBridge host={host} {...standardProps} />`
 *   beside `<Pane chat={host} />`; "Answer in chat" in full screen calls `host.requestFocus()`, which goes
 *   to the main chat's question composer (`openInChat`, requests/A21.md item 4).
 */

export { MiniChat, REDIRECT_MS, type ChatNotice } from './MiniChat.js'
export { REPLY_WATCH_MAX, speakable, watchReplies, type ReplyCheck, type ReplyWatch } from './announce.js'
export { MiniChatContext, useMiniChat, useMiniChatContext, type MiniChatContextValue, type MiniChatOptions, type MiniChatWiring } from './context.js'
export { devChatHost } from './dev-host.js'
export { FOCUS_CHAT_EVENT } from './events.js'
export { useGated, type GatedHold } from './gated.js'
export { CHAT_MESSAGES, feedFrom, LiveChatHost, TOOL_RUN, type ChatSliceLike, type FeedExtra, type LiveChatInputs, type LiveChatOptions, type NodeLike, type PendingSubmissionLike, type RunningCallLike } from './live.js'
export { endStreams, streamingKeys } from './settle.js'
export { LiveChatBridge, type LiveChatBridgeProps, type SessionLike } from './Bridge.js'
export { enterMode, InputSender, isCommand, type InputActionsLike, type InputStateLike, type QueuedMessageLike, type SubmitMode } from './send.js'
export { MiniChatUi, draftOf, resetChatMemory, setDraftOf, type ChatPaneState, type ChatUiState } from './state.js'
export { autoGrow, compactText, fieldHeight, FIELD_MAX, FIELD_MIN, growIfShown, inlineRuns, parseArgs, plainLine, toolSummary, type TextRun } from './text.js'
export type { MiniChatFeed, MiniChatHost, MiniChatItem, MiniChatSendResult } from './types.js'
