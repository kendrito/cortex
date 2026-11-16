/**
 * Replies that stopped streaming with their run (requests/A20.md item 32): when the orchestrator the chat
 * follows is paused or finished, the replies that were streaming at that moment (`streamingKeys`, taken by
 * the chat when its run stops) lose their caret and the log is no longer busy for them, whatever the
 * conversation still says. A reply of a newer turn (a follow-up sent after the run finished, a message to a
 * paused orchestrator) is not among them and streams as usual, caret and busy log included. Pure; each
 * settled row is made once per streaming row object (WeakMap) and a list once per key set, so a re-render
 * keeps the same rows, and a list with none of the keys streaming is returned as it is (MASTER-PLAN D.1).
 */

import type { MiniChatItem } from './types.js'

const SETTLED = new WeakMap<MiniChatItem, MiniChatItem>()
const LISTS = new WeakMap<ReadonlySet<string>, WeakMap<readonly MiniChatItem[], readonly MiniChatItem[]>>()
const NONE: ReadonlySet<string> = new Set()

type Reply = Extract<MiniChatItem, { kind: 'assistant' }>

function caught(it: MiniChatItem, keys: ReadonlySet<string>): it is Reply {
  return it.kind === 'assistant' && it.streaming && keys.has(it.key)
}

function settle(it: MiniChatItem, keys: ReadonlySet<string>): MiniChatItem {
  if (!caught(it, keys)) return it
  let s = SETTLED.get(it)
  if (s === undefined) { s = { ...it, streaming: false }; SETTLED.set(it, s) }
  return s
}

/** The keys of the replies streaming in `items`; one shared empty set when none does. */
export function streamingKeys(items: readonly MiniChatItem[]): ReadonlySet<string> {
  let out: Set<string> | null = null
  for (const it of items) if (it.kind === 'assistant' && it.streaming) (out ??= new Set()).add(it.key)
  return out ?? NONE
}

/** `items` with the streaming replies whose keys are in `keys` settled; the same array when none is. */
export function endStreams(items: readonly MiniChatItem[], keys: ReadonlySet<string>): readonly MiniChatItem[] {
  if (keys.size === 0 || !items.some(i => caught(i, keys))) return items
  let byList = LISTS.get(keys)
  if (byList === undefined) { byList = new WeakMap(); LISTS.set(keys, byList) }
  let out = byList.get(items)
  if (out === undefined) { out = items.map(i => settle(i, keys)); byList.set(items, out) }
  return out
}
