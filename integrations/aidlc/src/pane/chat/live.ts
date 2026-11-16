/**
 * The real conversation as the mini chat's feed (MASTER-PLAN A.7). The client (A20) renders
 * `LiveChatBridge` beside the pane; it reads the session-standard hooks the tab body already receives
 * (`useConversation(c => c.views.get('chat')?.legacy)`, `useSession(s => s.running)`, `useInput`,
 * `inputActions`) and pushes them here. `feedFrom` maps them to the compact list; the host notifies only
 * when the list really changed, and unchanged rows keep their identity, so a streaming chunk re-renders
 * one row (MASTER-PLAN D.1).
 *
 * What the list shows (FINAL-DESIGN 5.10, the mockup's `updateChat`): the main orchestrator's last eight
 * messages, the person's on the right and the orchestrator's as plain text and inline code; tool calls as
 * one-line rows (at most three in a row, the newest); the message being written streams with a caret while
 * its turn is open (a turn that ended keeps the words without one, requests/A20.md item 32); the
 * person's messages that wait for a turn are "Queued". A message the person just sent shows at once from
 * the session's local echo (`SessionSnapshot.pendingSubmissions`, as the main chat and its queue dock do)
 * and keeps its row, keyed by the prompt's request id, when its queue row or its durable node arrives.
 * Context injections, commands, compaction markers,
 * retries, subagent calls and messages the person did not write (goal prompts, subagent results) stay in
 * the main chat. Types are structural: no runtime import of another Cortex package (A.7).
 */

import { InputSender, type InputActionsLike, type InputStateLike, type QueuedMessageLike, type SubmitMode } from './send.js'
import { CHAT } from '../model/index.js'
import { compactText, toolSummary } from './text.js'
import type { MiniChatFeed, MiniChatHost, MiniChatItem, MiniChatSendResult } from './types.js'

/** How many messages the chat keeps (mockup `run.chat.slice(-8)`). */
export const CHAT_MESSAGES = 8
/** Consecutive tool rows kept between two messages (the newest ones). */
export const TOOL_RUN = 3

/* ------------------------------------------------------------------ structural input shapes */

export interface ContentLike { readonly type: string; readonly text?: string }
export interface BlockLike { readonly kind: string; readonly text?: string }
export interface NodeLike {
  readonly kind: string
  readonly seq: number
  readonly turn?: number
  readonly step?: number
  readonly content?: readonly ContentLike[]
  readonly blocks?: readonly BlockLike[]
  readonly source?: unknown
  readonly messageId?: string
  readonly callId?: string
  readonly parentCallId?: string
  readonly call?: { readonly name: string; readonly argsRaw: string } | null
  readonly isError?: boolean
}
export interface RunningCallLike {
  readonly callId: string
  readonly name: string
  readonly phase: string
  readonly argsRaw?: string
  readonly parentCallId?: string
}
/** The chat view's `legacy` slice (`ChatSnapshot.legacy` of `@cortex/client-ui-chat`). */
export interface ChatSliceLike {
  readonly nodes: readonly NodeLike[]
  readonly partial: { readonly turn: number; readonly step: number; readonly blocks: readonly BlockLike[] } | null
  readonly runningCalls: readonly RunningCallLike[]
}

/**
 * A local prompt-submission echo (`PendingSubmission` of `api-session-controller`): shown at once, before
 * the host admits it. `placement` is fixed when the submission begins: 'queued' waits for a turn
 * ("Queued"), 'transcript' and 'steering' are in the conversation.
 */
export interface PendingSubmissionLike {
  readonly requestId: string
  readonly placement: string
  readonly text: string
  readonly attachments?: readonly unknown[]
}

/** Message sources that are the person's own words (`MessageSourceMap` kinds). */
const PERSON_SOURCES = new Set(['user', 'user-question-reply'])

function sourceKind(source: unknown): string | null {
  if (typeof source !== 'object' || source === null) return null
  const k = (source as { kind?: unknown }).kind
  return typeof k === 'string' ? k : null
}
/** The prompt request id a durable user node or a queue row echoes (`source.rpcId`), or null. */
function rpcIdOf(source: unknown): string | null {
  if (typeof source !== 'object' || source === null) return null
  const s = source as { kind?: unknown; rpcId?: unknown }
  return s.kind === 'user' && typeof s.rpcId === 'string' ? s.rpcId : null
}
/** One key per prompt across its local echo, its queue row and its durable node (keyed in place). */
const promptKey = (rpcId: string): string => `p:${rpcId}`

function personText(content: readonly ContentLike[] | undefined): { text: string; rich: boolean } {
  let text = ''; let rich = false
  for (const b of content ?? []) {
    if (b.type === 'text' && typeof b.text === 'string') text += (text === '' ? '' : '\n') + b.text
    else if (b.type === 'image' || b.type === 'file') rich = true
  }
  const c = compactText(text)
  return { text: c.text, rich: rich || c.rich }
}
function assistantText(blocks: readonly BlockLike[] | undefined): { text: string; rich: boolean } {
  let text = ''; let rich = false
  for (const b of blocks ?? []) {
    if (b.kind === 'text' && typeof b.text === 'string') text += (text === '' ? '' : '\n\n') + b.text
    else if (b.kind === 'image') rich = true
  }
  const c = compactText(text)
  return { text: c.text, rich: rich || c.rich }
}

type Entry =
  | { kind: 'msg'; item: Extract<MiniChatItem, { kind: 'user' | 'assistant' }> }
  | { kind: 'tool'; item: Extract<MiniChatItem, { kind: 'tool' }> }

/**
 * One entry per log node, memoised per node object (MASTER-PLAN D.1): the bridge maps the log on every
 * streaming chunk, and a settled node never changes (the chat view publishes a new node object for a new
 * state), so its text is compacted and its tool arguments parsed once, not once per chunk.
 */
const ENTRIES = new WeakMap<NodeLike, Entry | null>()
function nodeEntry(n: NodeLike): Entry | null {
  const hit = ENTRIES.get(n)
  if (hit !== undefined) return hit
  const e = buildEntry(n)
  ENTRIES.set(n, e)
  return e
}

/** A node that becomes a tool row: a top-level call with its result (cheap; no argument parsing). */
function isToolRow(n: NodeLike): boolean {
  return n.kind === 'tool-result' && n.parentCallId === undefined && !!n.call && n.callId !== undefined
}

/**
 * The argument summary of a call still running, memoised per call: a call's `argsRaw` grows while it
 * streams and then stays, so an unchanged call is parsed once. Bounded: the map is dropped when it grows.
 */
const RUNNING = new Map<string, { name: string; raw: string | undefined; summary: string }>()
function runningSummary(c: RunningCallLike): string {
  const m = RUNNING.get(c.callId)
  if (m && m.name === c.name && m.raw === c.argsRaw) return m.summary
  const summary = toolSummary(c.name, c.argsRaw)
  if (RUNNING.size >= 64) RUNNING.clear()
  RUNNING.set(c.callId, { name: c.name, raw: c.argsRaw, summary })
  return summary
}

function buildEntry(n: NodeLike): Entry | null {
  switch (n.kind) {
    case 'user': {
      const k = sourceKind(n.source)
      if (k !== null && !PERSON_SOURCES.has(k)) return null
      const t = personText(n.content)
      if (t.text === '' && !t.rich) return null
      const rpc = rpcIdOf(n.source)
      return { kind: 'msg', item: { kind: 'user', key: rpc !== null ? promptKey(rpc) : `u:${String(n.seq)}`, text: t.text, queued: false, ...(t.rich ? { rich: true } : {}) } }
    }
    case 'steering': {
      const t = personText(n.content)
      if (t.text === '' && !t.rich) return null
      const rpc = rpcIdOf(n.source)
      return { kind: 'msg', item: { kind: 'user', key: rpc !== null ? promptKey(rpc) : `u:${n.messageId ?? String(n.seq)}`, text: t.text, queued: false, ...(t.rich ? { rich: true } : {}) } }
    }
    case 'assistant': {
      const t = assistantText(n.blocks)
      if (t.text === '' && !t.rich) return null   // a step that only called tools
      return { kind: 'msg', item: { kind: 'assistant', key: `a:${String(n.turn ?? n.seq)}:${String(n.step ?? 0)}`, text: t.text, full: t.text, streaming: false, old: false, ...(t.rich ? { rich: true } : {}) } }
    }
    case 'tool-result': {
      if (n.parentCallId !== undefined || !n.call || n.callId === undefined) return null
      return { kind: 'tool', item: { kind: 'tool', key: `t:${n.callId}`, name: n.call.name, summary: toolSummary(n.call.name, n.call.argsRaw), status: n.isError === true ? 'failed' : 'ok' } }
    }
    default:
      return null
  }
}

function pendingEntry(p: PendingSubmissionLike): Entry {
  const c = compactText(p.text)
  const rich = c.rich || (p.attachments?.length ?? 0) > 0
  return { kind: 'msg', item: { kind: 'user', key: promptKey(p.requestId), text: c.text, queued: p.placement === 'queued', ...(rich ? { rich: true } : {}) } }
}

/**
 * The request ids of `pending` whose durable node is already in the log (the session drops an echo once
 * it has observed it; the log can be ahead of that in one publication, as the main chat's ChatView knows).
 * Scans from the end and stops once every echo is found: echoes are recent.
 */
function observedPrompts(nodes: readonly NodeLike[], pending: readonly PendingSubmissionLike[]): Set<string> {
  const want = new Set(pending.map(p => p.requestId))
  const seen = new Set<string>()
  for (let i = nodes.length - 1; i >= 0 && seen.size < want.size; i--) {
    const n = nodes[i]!
    if (n.kind !== 'user' && n.kind !== 'steering') continue
    const rpc = rpcIdOf(n.source)
    if (rpc !== null && want.has(rpc)) seen.add(rpc)
  }
  return seen
}

/** What the feed is made of besides the log and the queue. */
export interface FeedExtra {
  /** The session's local prompt echoes (`SessionSnapshot.pendingSubmissions`). */
  readonly pending?: readonly PendingSubmissionLike[]
  /** The feed's source (`MiniChatFeed.source`): the session key once its log is loaded, else null. */
  readonly source?: string | null
  /**
   * The session's turn is open (`SessionSnapshot.running`); left out counts as open. A message being
   * written streams only while it is: once the turn ended its partial is kept without a caret.
   */
  readonly running?: boolean
}

/** How far back from the newest node `turnEnded` looks for a node that has a turn. */
const TURN_SCAN = 256

/**
 * Whether the log shows that the turn of the message being written has ended (requests/A20.md item 32): a
 * newer turn's node, a node of a later step of the same turn, or the turn's error or token-limit row.
 * Looks back from the newest node to the first one that has a turn (nodes without one, such as the
 * nodes without one are passed over), at most TURN_SCAN nodes.
 */
function turnEnded(nodes: readonly NodeLike[], turn: number, step: number): boolean {
  for (let i = nodes.length - 1, seen = 0; i >= 0 && seen < TURN_SCAN; i--, seen++) {
    const n = nodes[i]!
    if (typeof n.turn !== 'number') continue
    if (n.turn > turn) return true
    if (n.turn < turn) return false
    if (n.kind === 'turn-error' || n.kind === 'turn-max-tokens') return true
    return typeof n.step === 'number' && n.step > step
  }
  return false
}

function sameItem(a: MiniChatItem, b: MiniChatItem): boolean {
  const ka = Object.keys(a); const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) if ((a as unknown as Record<string, unknown>)[k] !== (b as unknown as Record<string, unknown>)[k]) return false
  return true
}

/**
 * The compact list for a chat slice and the input queue. `prev` is the last feed: unchanged rows (and the
 * whole feed, when nothing changed) keep their identity.
 */
export function feedFrom(slice: ChatSliceLike | null | undefined, queue: readonly QueuedMessageLike[] | undefined, prev: MiniChatFeed | null = null, extra: FeedExtra = {}): MiniChatFeed {
  const nodes = slice?.nodes ?? []
  // what is still arriving: the message being written, the calls in flight, the person's sent and queued messages
  const live: Entry[] = []
  const liveKeys = new Set<string>()
  const add = (e: Entry): void => { if (!liveKeys.has(e.item.key)) { liveKeys.add(e.item.key); live.push(e) } }
  const partial = slice?.partial ?? null
  if (partial) {
    const t = assistantText(partial.blocks)
    // it streams while its turn is open: a turn that ended (the session stopped, or the log shows the end)
    // keeps the words that arrived without a caret
    const streaming = extra.running !== false && !turnEnded(nodes, partial.turn, partial.step)
    if (t.text !== '' || t.rich) add({ kind: 'msg', item: { kind: 'assistant', key: `a:${String(partial.turn)}:${String(partial.step)}`, text: t.text, full: t.text, streaming, old: false, ...(t.rich ? { rich: true } : {}) } })
  }
  for (const c of slice?.runningCalls ?? []) {
    if (c.parentCallId !== undefined) continue
    add({ kind: 'tool', item: { kind: 'tool', key: `t:${c.callId}`, name: c.name, summary: c.phase === 'start' ? runningSummary(c) : '', status: 'running' } })
  }
  // local echoes whose durable node is not in the log yet (QueueDock / ChatView rules): a conversation echo
  // comes before the queue (its queue row is not drawn twice), a queued echo after the queue rows
  const pending = extra.pending ?? []
  let echoes = pending
  if (pending.length > 0) { const done = observedPrompts(nodes, pending); echoes = pending.filter(p => !done.has(p.requestId)) }
  for (const p of echoes) if (p.placement !== 'queued') add(pendingEntry(p))
  ;(queue ?? []).forEach((m, i) => {
    const rpc = rpcIdOf(m.source)
    const t = personText(m.content as readonly ContentLike[] | undefined)
    add({ kind: 'msg', item: { kind: 'user', key: rpc !== null ? promptKey(rpc) : `q:${m.id ?? String(i)}`, text: t.text, queued: true, ...(t.rich ? { rich: true } : {}) } })
  })
  for (const p of echoes) if (p.placement === 'queued') add(pendingEntry(p))
  // then the settled log, newest first, until the window holds its messages (a key already drawn is skipped).
  // `tail` counts the tool rows since the newest message the way the run cap below counts them (the live
  // rows before the first live message continue the log's last run): a tool node in a run that already
  // holds TOOL_RUN rows would be dropped, so it is passed over without building its row (no argument
  // parse), which keeps a long tool-only stretch cheap on every chunk (D.1).
  const seen = new Set(liveKeys)
  let messages = 0
  let tail = 0
  let lead = true
  for (const e of live) {
    if (e.kind === 'msg') { messages++; lead = false } else if (lead) tail++
  }
  const back: Entry[] = []
  for (let i = nodes.length - 1; i >= 0 && messages < CHAT_MESSAGES; i--) {
    const n = nodes[i]!
    if (tail >= TOOL_RUN && isToolRow(n)) continue
    const e = nodeEntry(n)
    if (!e || seen.has(e.item.key)) continue
    seen.add(e.item.key)
    back.push(e)
    if (e.kind === 'msg') { messages++; tail = 0 } else tail++
  }
  back.reverse()
  // a run of tool rows keeps its newest TOOL_RUN rows
  const all = [...back, ...live]
  const kept: Entry[] = []
  let run = 0
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i]!
    if (e.kind === 'tool') { if (run++ >= TOOL_RUN) continue } else run = 0
    kept.push(e)
  }
  kept.reverse()
  // every orchestrator message but the newest message is `old` (mockup: i < msgs.length - 1)
  let lastMsg = -1
  for (let i = kept.length - 1; i >= 0; i--) if (kept[i]!.kind === 'msg') { lastMsg = i; break }
  const prevBy = new Map<string, MiniChatItem>()
  for (const it of prev?.items ?? []) prevBy.set(it.key, it)
  let lastText: string | null = null
  const items: MiniChatItem[] = []
  for (let i = 0; i < kept.length; i++) {
    let item: MiniChatItem = kept[i]!.item
    if (item.kind === 'assistant') { item = { ...item, old: i !== lastMsg }; lastText = item.full }
    const was = prevBy.get(item.key)
    items.push(was && sameItem(was, item) ? was : item)
  }
  const last = lastText ?? lastAssistant(nodes) ?? CHAT.noMessages
  const source = extra.source
  if (prev && prev.last === last && prev.source === source && prev.items.length === items.length && prev.items.every((it, i) => it === items[i])) return prev
  return source === undefined ? { last, items } : { last, items, source }
}

/** The newest orchestrator text anywhere in the loaded log (the collapsed bar's line when the window has none). */
function lastAssistant(nodes: readonly NodeLike[]): string | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]!
    if (n.kind !== 'assistant') continue
    const e = nodeEntry(n)
    if (e && e.item.kind === 'assistant' && e.item.full !== '') return e.item.full
  }
  return null
}

/* ------------------------------------------------------------------ the host */

export interface LiveChatOptions {
  /** Leave the compact view for the main chat (A20: out of full screen, the main composer focused). */
  openInChat(): void
}

/** Everything the bridge pushes, in one call per commit (fields left out keep their value). */
export interface LiveChatInputs {
  /** The chat view's legacy slice (`useConversation(c => c.views.get('chat')?.legacy)`). */
  slice?: ChatSliceLike | null
  /** The session's turn is open (`SessionSnapshot.running`). */
  running?: boolean
  /** The foreground session (`SessionSnapshot.sessionId`): the feed's source. */
  sessionId?: string | null
  /** The session's log is open (`SessionSnapshot.openState === 'open'`); never pushed counts as open. */
  open?: boolean
  /** Local prompt echoes (`SessionSnapshot.pendingSubmissions`). */
  pending?: readonly PendingSubmissionLike[]
  /** The session can be steered (not a subagent, or a continuable one). */
  steeringAvailable?: boolean
  /** The person's busy-Enter setting, when the composition hands it over (requests/A21.md item 10). */
  busyEnter?: SubmitMode | null
  /** `useInput` state and the `inputActions` it belongs to (always pushed together). */
  input?: { state: InputStateLike | null; actions: InputActionsLike | null }
}

const NO_PENDING: readonly PendingSubmissionLike[] = []

/**
 * The mini chat's door to the real conversation. A20 creates one per pane (its body), renders
 * `LiveChatBridge` with it beside the pane and passes it to the pane as `chat`.
 */
export class LiveChatHost implements MiniChatHost {
  readonly approvalRows = true
  /** A question is answered in the main chat's question composer (B11); a send from here would only queue. */
  readonly answersQuestions = false
  /** A reply streams only while the pane's orchestrator runs (requests/A20.md item 32). */
  readonly stopsWithRun = true
  private feed: MiniChatFeed | null = null
  private slice: ChatSliceLike | null | undefined = undefined
  private queue: readonly QueuedMessageLike[] | undefined = undefined
  private pending: readonly PendingSubmissionLike[] = NO_PENDING
  private sessionId: string | null = null
  private open = true
  /** The session's turn is open; undefined until the bridge pushes it (counts as open). */
  private running: boolean | undefined = undefined
  private readonly sender = new InputSender()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly opts: LiveChatOptions) {}

  /** The bridge's push: applies every field given and redraws at most once. */
  update(next: LiveChatInputs): void {
    let dirty = false
    if (next.running !== undefined) {
      this.sender.running = next.running
      // a turn that ends settles the message being written (its caret goes)
      if (next.running !== this.running) { this.running = next.running; if (this.slice?.partial) dirty = true }
    }
    if (next.steeringAvailable !== undefined) this.sender.steeringAvailable = next.steeringAvailable
    if (next.busyEnter !== undefined) this.sender.busyEnter = next.busyEnter
    if (next.input !== undefined) {
      this.sender.setInput(next.input.state, next.input.actions)
      const q = next.input.state?.queue
      if (q !== this.queue) { this.queue = q; dirty = true }
    }
    if (next.slice !== undefined && next.slice !== this.slice) { this.slice = next.slice; dirty = true }
    if (next.pending !== undefined && next.pending !== this.pending) { this.pending = next.pending; dirty = true }
    if (next.sessionId !== undefined && next.sessionId !== this.sessionId) { this.sessionId = next.sessionId; dirty = true }
    if (next.open !== undefined && next.open !== this.open) { this.open = next.open; dirty = true }
    if (dirty) this.refresh()
  }

  /** The chat view's legacy slice and the session's running flag. */
  setConversation(slice: ChatSliceLike | null | undefined, running: boolean): void { this.update({ slice: slice ?? null, running }) }

  /** The input state and the actions it belongs to. */
  setInput(state: InputStateLike | null | undefined, actions: InputActionsLike | null | undefined): void {
    this.update({ input: { state: state ?? null, actions: actions ?? null } })
  }

  /**
   * The pane's "Answer in chat" in full screen (A20 `focusMiniChat`). In the app an orchestrator question is
   * answered in the main chat's question composer (B11, MASTER-PLAN E.4 #6650/#5609), which holds the main
   * composer seat while the run waits; a message from the mini chat would only be queued. So this is
   * `openInChat`: full screen is left and the main composer seat (the question composer) takes focus. The
   * mini chat field is focused this way only in the harness (`dev-host.ts`, mockup).
   */
  requestFocus(): void { this.opts.openInChat() }

  get = (): MiniChatFeed | null => this.feed
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  send(text: string): MiniChatSendResult { return this.sender.send(text) }
  openInChat(): void { this.opts.openInChat() }

  dispose(): void { this.listeners.clear() }

  private refresh(): void {
    // the source is known once a log is loaded: until then a change is never counted as a new message
    const source = this.slice != null && this.open ? (this.sessionId ?? '') : null
    const next = feedFrom(this.slice, this.queue, this.feed, { pending: this.pending, source, ...(this.running !== undefined ? { running: this.running } : {}) })
    if (next === this.feed) return
    this.feed = next
    for (const fn of [...this.listeners]) fn()
  }
}
