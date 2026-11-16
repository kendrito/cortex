/**
 * The mini chat fixture (MASTER-PLAN A.7 "Parity"): the mockup's exact mini chat content as a scripted
 * conversation, so the chat is part of the picture matrix and of the jump and truncation probes. The
 * harness and the in-app dev source feed this view to the mini chat (A21); in live runs the real
 * conversation is mapped to the same shape.
 *
 * What the mockup shows (its `updateChat`), item by item: a header with the orchestrator orb, its status
 * ring and status word; one tool row ("aidlc_status"); the last eight messages, the person's on the right
 * (with "Queued" while the orchestrator works) and the orchestrator's as plain text, older ones in ink-2,
 * the newest streaming with a caret; the collapsed bar shows the last orchestrator message.
 * The mockup draws no approval row in the chat; `approvalRow: true` adds the compact row of A.7 for the
 * A21 tests (off by default, so pictures match the mockup).
 */

import type { MockRun } from './mock.js'
import type { Player } from './player.js'

/** Every fixed string of the mockup's mini chat. */
export const CHAT_COPY = {
  who: 'Orchestrator',
  placeholder: 'Message the orchestrator',
  label: 'Message the orchestrator',
  hint: "Goes to this session's main agent.",
  jump: 'Jump to latest',
  queued: 'Queued',
  empty: 'No messages yet',
  log: 'Conversation with the orchestrator',
  region: 'Mini chat',
  collapse: 'Collapse the chat',
  expand: 'Expand the chat',
  unread: 'New message',
  send: 'Send',
  review: 'Review',
  attachRedirect: 'Attach files in the main chat',
  openInChat: 'Open in chat',
} as const

export type MiniChatStatus = 'working' | 'waiting for you' | 'paused' | 'idle'
/** Orb ring: the mockup's `s-running`, `s-waiting`, `s-paused`, or no ring when done. */
export type MiniChatOrb = 'running' | 'waiting' | 'paused' | 'done'

export type MiniChatItem =
  | { kind: 'tool'; key: string; name: string; summary: string; status: 'ok' | 'running' | 'failed' }
  | { kind: 'user'; key: string; text: string; queued: boolean }
  | { kind: 'assistant'; key: string; text: string; full: string; streaming: boolean; old: boolean }
  | { kind: 'approval'; key: string; title: string; action: string }

export interface MiniChatView {
  orb: MiniChatOrb
  status: MiniChatStatus
  /** The last orchestrator message, whole (the collapsed bar shows it on one line with an ellipsis). */
  last: string
  items: MiniChatItem[]
  /**
   * The run dot at the pane's start (requests/A21.md item 29; same name and type as `MiniChatFeed.startUnread`):
   * true only on the views of a live scenario (`scn=general` or `scn=translation`) booted with a positive
   * `at=`, as the mockup's boot (line 2496) builds the narrow sheet first and then replays the run, so every
   * orchestrator line lights `#mc-unread`. Absent otherwise: the other scenarios boot their state before the
   * sheet (no dot), a live run without `at=` lights the dot through its new messages, and the second session
   * or a dev-bar switch is not a new message.
   */
  startUnread?: boolean
}

/** `startUnread`: set by `DevSource` only for the run its `at=` boot replayed (see `MiniChatView.startUnread`). */
export interface ChatFixtureOptions { approvalRow?: boolean; startUnread?: boolean }

/** How many messages the mockup keeps in the chat (`run.chat.slice(-8)`). */
export const CHAT_WINDOW = 8

function statusOf(r: MockRun): MiniChatStatus {
  const o = r.orch
  if (o.status === 'done') return 'idle'
  if (r.approval !== null || r.held !== undefined || (r.question !== undefined && r.question !== null)) return 'waiting for you'
  return o.status === 'paused' ? 'paused' : 'working'
}

/** The mini chat for the player's current state (null when there is no run: off, not set up). */
export function chatView(p: Player, opts: ChatFixtureOptions = {}): MiniChatView | null {
  const r = p.run; if (r === null || p.loading) return null
  const orb: MiniChatOrb = r.orch.status === 'waiting' ? 'waiting' : r.orch.status === 'done' ? 'done' : r.orch.status === 'paused' ? 'paused' : 'running'
  const lastMsg = r.chat.slice().reverse().find(m => m.who === 'orch')
  const first = Math.max(0, r.chat.length - CHAT_WINDOW)
  const msgs = r.chat.slice(first)
  const items: MiniChatItem[] = [{ kind: 'tool', key: 'tool:aidlc_status', name: 'aidlc_status', summary: '', status: 'ok' }]
  msgs.forEach((m, i) => {
    const key = `msg:${String(first + i)}`
    if (m.who === 'you') items.push({ kind: 'user', key, text: m.text, queued: m.queued === true })
    else items.push({ kind: 'assistant', key, text: m.text.slice(0, m.shown), full: m.text, streaming: m.shown < m.text.length, old: i < msgs.length - 1 })
  })
  if (opts.approvalRow === true && r.approval !== null) items.push({ kind: 'approval', key: 'approval', title: r.approval.title, action: CHAT_COPY.review })
  const view: MiniChatView = { orb, status: statusOf(r), last: lastMsg !== undefined ? lastMsg.text : CHAT_COPY.empty, items }
  if (opts.startUnread === true) view.startUnread = true
  return view
}

/**
 * The mini chat of the harness's second session (`DevSource.switchSession`, requests/A21.md item 22 check 2):
 * its own conversation, holding only what the person typed there (no orchestrator turn, no tool row), so a
 * switch shows a different stream. Null while there is no run, as `chatView`.
 */
export function sessionChatView(p: Player, typed: readonly string[]): MiniChatView | null {
  if (p.run === null || p.loading) return null
  const first = Math.max(0, typed.length - CHAT_WINDOW)
  const items: MiniChatItem[] = typed.slice(first).map((text, i) => ({ kind: 'user', key: `s2:${String(first + i)}`, text, queued: false }))
  return { orb: 'done', status: 'idle', last: CHAT_COPY.empty, items }
}
