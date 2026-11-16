/**
 * Host marks on the campaign's own run records (R3-1). The design approval, its terms, the oracle
 * digest, the suite baseline, a narrowed network choice and a take-over are read back from the
 * session's `plugin:aidlc/run` records after every load. Other writers also put text into such
 * records (a blocker note the model chose, a stop message read from the workspace), so the note
 * text alone proves nothing: a record counts only when its note ends with a mark that only the
 * host can make.
 *
 * The mark is ` [host <time>.<mac>]`: the host clock in base 36 and the first 24 hex digits of an
 * HMAC-SHA256 over the campaign id, that time and the note text. The key is derived from the
 * installation's review key (kit/review-key.ts), which the host alone is given; it never appears in
 * a note, a log or a message. The campaign id is part of the MAC, so a mark of one campaign proves
 * nothing for another; the time is part of it, so a reader can refuse a marked note that is older
 * than one it already accepted in the same log (an old approval copied again by someone else).
 *
 * Without a key nothing can be marked or read: the campaign then counts as not approved (nothing
 * builds or downloads) and the approval is refused with the reason.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/** The MAC of a text as hex, or null when the host has no key. */
export type NoteSigner = (text: string) => string | null

/** Characters a mark adds to a note (the contract caps a run record note at 400). */
export const MARK_ROOM = 46

const MAC_HEX = 24
const MARK = / \[host ([0-9a-z]{1,11})\.([0-9a-f]{24})\]$/u

/** A signer over a key source (the key is read at every call, so a key made later is found). */
export function signerFor(key: () => string | null): NoteSigner {
  return text => {
    const secret = key()
    if (secret === null || secret === '') return null
    return createHmac('sha256', `cortex-campaign-note:${secret}`).update(text).digest('hex').slice(0, MAC_HEX)
  }
}

const payload = (runId: string, time: string, note: string): string => `${runId}\n${time}\n${note}`

/** The note with the host mark for this campaign and time, or null when it cannot be signed. */
export function markNote(sign: NoteSigner | undefined, runId: string, note: string, at: number): string | null {
  if (sign === undefined) return null
  const time = Math.max(0, Math.floor(at)).toString(36)
  const mac = sign(payload(runId, time, note))
  return mac === null ? null : `${note} [host ${time}.${mac}]`
}

/** The text and time of a note the host marked for this campaign, or null (no mark, a wrong one, no key). */
export function readMark(sign: NoteSigner | undefined, runId: string, note: string | null | undefined): { text: string; at: number } | null {
  if (sign === undefined || typeof note !== 'string') return null
  const m = MARK.exec(note)
  if (m === null) return null
  const text = note.slice(0, m.index)
  const want = sign(payload(runId, m[1]!, text))
  if (want === null) return null
  const a = Buffer.from(want, 'utf8')
  const b = Buffer.from(m[2]!, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return { text, at: Number.parseInt(m[1]!, 36) }
}

/** A note without its mark (for display and for comparing the words). */
export function bareNote(note: string | null | undefined): string | null {
  if (typeof note !== 'string') return null
  const m = MARK.exec(note)
  return m === null ? note : note.slice(0, m.index)
}
