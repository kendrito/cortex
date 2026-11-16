/**
 * The mini chat's data shapes (MASTER-PLAN A.7, FINAL-DESIGN 5.10). The chat is the pane's own compact
 * list and input: it never mounts the host's conversation factory. What it draws comes through one door,
 * `MiniChatHost`: the scripted fixture in the harness (`dev-host.ts`) and the real conversation in the
 * app (`live.ts`, fed by `LiveChatBridge`). The header (orb, ring, status word) comes from the pane's own
 * view model (`PaneView.chat`), so both sources show the same words as the rest of the pane.
 *
 * These shapes are a superset of the chat fixture's (`dev/chat-fixture.ts` `MiniChatView`): every fixture
 * view is a valid `MiniChatFeed`.
 */

/** One row of the compact list. Keys are stable for the life of the row (keyed in-place updates, D.1). */
export type MiniChatItem =
  /** A tool call as one line: a status dot and the tool name with a short argument summary, never output. */
  | { kind: 'tool'; key: string; name: string; summary: string; status: 'ok' | 'running' | 'failed' }
  /** The person's message, on the right; "Queued" under it while it waits for the orchestrator. */
  | { kind: 'user'; key: string; text: string; queued: boolean; rich?: boolean }
  /**
   * The orchestrator's message as plain text and inline code. `text` is what has arrived, `full` the whole
   * message when known; `streaming` draws the caret; `old` is every message but the newest (ink-2).
   * `rich`: the message also holds code blocks, images or diffs, which only the main chat shows.
   */
  | { kind: 'assistant'; key: string; text: string; full: string; streaming: boolean; old: boolean; rich?: boolean }
  /** A gate approval waiting for the person, as one compact row: title plus "Review" (focuses the Now card). */
  | { kind: 'approval'; key: string; title: string; action: string }
  /** An orchestrator question, as one compact row like an approval. */
  | { kind: 'question'; key: string; title: string; action: string }

/** What the host feeds the chat. `orb` and `status` are the fixture's own copy of the header; the chat draws the header from the pane's view. */
export interface MiniChatFeed {
  /** The last orchestrator message, whole (the collapsed bar shows it on one line with an ellipsis). */
  last: string
  items: readonly MiniChatItem[]
  orb?: 'running' | 'waiting' | 'paused' | 'done'
  status?: string
  /**
   * Which conversation this feed shows: the session key once its log is loaded, null while nothing is
   * loaded (the live host before its first publication or while history opens). The run dot counts a new
   * message only between two feeds of the same loaded source. Absent (the fixture) counts as one source.
   */
  source?: string | null
  /**
   * The messages this feed holds were replayed while the narrow sheet was already its bar, so they count as
   * arrived there: the run dot at the pane's start. Only the harness fixture sets it, for the mockup boot
   * that replays a live scenario with `at=` after the skeleton is built (mockup `say()` with `chatMin` set);
   * a feed that opens with history (the live host, the fixture's finished, kit, paused, held, stale and
   * question scenarios) leaves it absent, which means false: what was there before the pane opened is not
   * something that arrived while the chat was collapsed (FINAL-DESIGN 5.10).
   */
  startUnread?: boolean
}

/** The outcome of a send. A refused send keeps the person's text in the field. */
export type MiniChatSendResult =
  | { ok: true; queued: boolean }
  /**
   * `empty`: nothing to send. `command`: a slash command, which goes in the main chat. `busy`: the main
   * composer is running or holding a command, or its draft holds reference chips. `files`: the main
   * composer holds attachments that would leave with this message. `unavailable`: no conversation is
   * connected. Every refusal shows its own line under the field.
   */
  | { ok: false; reason: 'empty' | 'command' | 'busy' | 'files' | 'unavailable' }

/** The one door between the mini chat and its conversation. */
export interface MiniChatHost {
  get(): MiniChatFeed | null
  subscribe(onChange: () => void): () => void
  /** Send to the session's main agent down the same path as the main composer. */
  send(text: string): MiniChatSendResult
  /** Leave the compact view for the main chat (code blocks, images, diffs, attachments). */
  openInChat(): void
  /**
   * Whether the chat adds the compact approval and question rows from the pane's Now card (A.7). The
   * harness leaves them out so its pictures pair with the mockup's (DEVIATIONS 7); the app shows them.
   */
  readonly approvalRows: boolean
  /**
   * Whether a message sent from the chat answers an open orchestrator question. The harness fixture does
   * (mockup `sendChat`). In the app a question holds the main chat's composer seat (the B11 question
   * composer) while the run waits for the answer; a plain send would only be queued and leave the question
   * open, so with a question on the Now card the chat keeps the text and points to the main chat.
   */
  readonly answersQuestions: boolean
  /**
   * Whether a reply's streaming follows the run (requests/A20.md item 32): the chat draws no caret (and no
   * busy log) while the pane's orchestrator is paused or finished, even if the conversation never
   * published that turn's end. The app's host does; the harness fixture types as the mockup does and
   * leaves it out.
   */
  readonly stopsWithRun?: boolean
  /**
   * The chat opens (also when squeezed or collapsed) and its field takes focus: the harness's "Answer in
   * chat" in full screen (mockup). In the app a question is answered in the main chat's question composer
   * (MASTER-PLAN E.4), so the pane's "Answer in chat" goes there (`LiveChatHost.requestFocus` is
   * `openInChat`, requests/A21.md item 4) and the live host has no focus request.
   */
  onFocusRequest?(fn: () => void): () => void
}
