/**
 * The scripted fixture as the mini chat's host (MASTER-PLAN A.7 "Parity"): the harness and the in-app dev
 * source hand the pane a `DevChatHost` (`dev/props.ts`: the mockup's exact chat, `chatView`); this adapts
 * it to `MiniChatHost`. The fixture adds no approval row unless it was asked to (`approvalRow`), so the
 * harness pictures pair with the mockup's (DEVIATIONS 7). A message sent while the fixture's question is
 * open answers it, as the mockup's `sendChat` does. "Answer in chat" in the harness is the window
 * event `FOCUS_CHAT_EVENT`, which opens the chat and focuses its field (mockup).
 *
 * Only a type comes from the dev folder (erased at build), so the product bundle carries nothing from
 * `src/pane/dev/` (requests/A20.md item 11). The event name is declared once, in the leaf `events.ts`
 * (importing it from the shell would make a cycle, since the pane imports the chat); pure.spec pins the
 * shell and dev props names to it.
 */

import type { DevChatHost } from '../dev/props.js'
import { FOCUS_CHAT_EVENT } from './events.js'
import type { MiniChatHost } from './types.js'

interface EventHost { addEventListener(t: string, fn: () => void): void; removeEventListener(t: string, fn: () => void): void }

export function devChatHost(chat: DevChatHost, openInChat: () => void = () => undefined): MiniChatHost {
  return {
    approvalRows: false,
    answersQuestions: true,   // the fixture answers its question from the chat (mockup sendChat)
    // the fixture's view as is (same object while unchanged, so the gated reader draws nothing new): its
    // `startUnread` (requests/A21.md item 29, A04) is the feed's, set only for a live scenario replayed
    // with `at=` after the skeleton made the narrow sheet its bar (mockup line 2496)
    get: () => chat.get(),
    subscribe: fn => chat.subscribe(fn),
    send(text) {
      const t = text.trim()
      if (t === '') return { ok: false, reason: 'empty' }
      const r = chat.send(t)
      return r === null ? { ok: false, reason: 'unavailable' } : { ok: true, queued: r.queued }
    },
    openInChat,
    onFocusRequest(fn) {
      const w = (globalThis as { window?: EventHost }).window
      if (!w) return () => undefined
      w.addEventListener(FOCUS_CHAT_EVENT, fn)
      return () => { w.removeEventListener(FOCUS_CHAT_EVENT, fn) }
    },
  }
}
