/**
 * Spoken replies of the mini chat (FINAL-DESIGN 13; adversarial pass 6, P6-13 and R2-4). The list is a polite
 * `role="log"`, as in the mockup, so a row that arrives whole (a tool line, an approval row, a reply that
 * was never streamed) is read by the log itself. A reply that streams is not: the log root is `aria-busy`
 * while it streams (Chromium honours busy only on the live region's root, IA2 `container-busy`), and once
 * it completes its whole text is announced once through the footer's status region (`mc-say`).
 *
 * `watchReplies` is the pure part: between two feeds of the same conversation it finds the reply that was
 * streaming and is now complete. Pure, no DOM; one pass over the rows per feed change.
 */

import { plainLine } from './text.js'
import type { MiniChatItem } from './types.js'

type Reply = Extract<MiniChatItem, { kind: 'assistant' }>

/** How many streamed replies the watch keeps while they wait for their complete form (oldest dropped). */
export const REPLY_WATCH_MAX = 8

/** What the watch remembers between two feeds. */
export interface ReplyWatch {
  /** The conversation the keys belong to (host, session and loaded source); null while nothing is loaded. */
  readonly scope: readonly unknown[] | null
  /** Keys of replies seen streaming and not yet seen complete, oldest first. */
  readonly pending: readonly string[]
}

export interface ReplyCheck {
  readonly watch: ReplyWatch
  /** The newest reply that was streaming in an earlier feed of the same conversation and is complete now. */
  readonly done: Reply | null
}

function sameScope(a: readonly unknown[] | null, b: readonly unknown[] | null): boolean {
  if (a === null || b === null || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

const NO_KEYS: readonly string[] = []

/**
 * The next watch and the reply that completed since `prev`. A new conversation (another host, session or
 * source, or nothing loaded) starts a fresh watch and announces nothing: history and a reply that was
 * already complete when it first appeared are never announced here (the log reads a new complete row). A
 * pending key that is missing from this feed stays pending (a stream's partial may leave one feed before
 * its settled node lands with the same key), up to `REPLY_WATCH_MAX` keys.
 */
export function watchReplies(prev: ReplyWatch | null, scope: readonly unknown[] | null, items: readonly MiniChatItem[]): ReplyCheck {
  if (scope === null) return { watch: { scope: null, pending: NO_KEYS }, done: null }
  const inScope = prev !== null && sameScope(prev.scope, scope)
  const was = inScope ? prev.pending : NO_KEYS
  let done: Reply | null = null
  const streaming: string[] = []
  const completed: string[] = []
  for (const it of items) {
    if (it.kind !== 'assistant') continue
    if (it.streaming) { streaming.push(it.key); continue }
    if (was.length > 0 && was.includes(it.key)) { done = it; completed.push(it.key) }
  }
  let pending: string[] = completed.length === 0 ? [...was] : was.filter(k => !completed.includes(k))
  for (const k of streaming) if (!pending.includes(k)) pending.push(k)
  if (pending.length > REPLY_WATCH_MAX) pending = pending.slice(pending.length - REPLY_WATCH_MAX)
  // an unchanged watch keeps its identity (most chunks of a stream change nothing here)
  if (inScope && pending.length === was.length && pending.every((k, i) => k === was[i])) return { watch: prev, done }
  return { watch: { scope, pending }, done }
}

/** A reply as one spoken line: plain text, inline code without its backticks, markdown marks out, lines joined by a space. */
export function speakable(text: string): string { return plainLine(text) }
