/**
 * Fit passes that need the browser's layout (MASTER-PLAN C.1 row `fitNames`, `fitRight`): they run after
 * a commit, in the motion layer, never in render (D.1 "no layout reads in render").
 *
 * - `fitNames`: an agent's name line keeps the role and "attempt N" whole; "from X" shows whole or not at
 *   all (it becomes a 12 px handoff glyph). All or nothing, never an ellipsis (FINAL-DESIGN 5.6 r2).
 * - `planRightColumn` / `fitRight`: how the full-screen right column yields (FINAL-DESIGN 3.2 r2, r4):
 *   (1) the chat shrinks to 200 px; (2) the inspector shrinks to its own content when that is under
 *   160 px, otherwise down to 96 px; (3) only then the chat falls to its 46 px bar, never while its field
 *   has focus or a draft, and that fall is not the person's choice; (4) last, the Now card scrolls inside
 *   itself under a max-height cap that moves on the column's budget.
 */

import { clsSel, idSel } from '../styles/cls.js'
import type { MotionEngine } from './engine.js'

export const SHORT = 'aidlc-short'

/** One name line: `rn` is the role (first child), `from` the "from X" part. Exposed for tests. */
export function nameFits(m: { fromTop: number; roleTop: number; scrollWidth: number; clientWidth: number }): boolean {
  return !(m.fromTop > m.roleTop + 2 || m.scrollWidth > m.clientWidth + 1)
}

/**
 * mockup fitNames(root), batched (MASTER-PLAN D.1): every class is cleared first, then every line is
 * measured, then the short ones are marked, so a commit forces at most one layout however many names
 * the pane shows (the mockup wrote and read per name, one layout each).
 */
export function fitNames(root: ParentNode | null): void {
  if (!root) return
  const lines = Array.from(root.querySelectorAll<HTMLElement>(clsSel('nm')))
  if (lines.length === 0) return
  // 1. writes: every line at its full form
  for (const el of lines) el.classList.remove(SHORT)
  // 2. reads: one layout for all of them
  const short: HTMLElement[] = []
  for (const el of lines) {
    const f = el.querySelector<HTMLElement>(clsSel('from'))
    const rn = el.firstElementChild as HTMLElement | null
    if (!f || !rn) continue
    if (!nameFits({ fromTop: f.offsetTop, roleTop: rn.offsetTop, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })) short.push(el)
  }
  // 3. writes: the lines that do not fit drop their "from X" part
  for (const el of short) el.classList.add(SHORT)
}

export interface RightColumnInput {
  colH: number           // the right column's height
  detH: number           // the detection strip block (target height)
  nowNat: number         // the Now card's natural height plus its 14 px top padding
  inspC: number          // the inspector content plus its 30 px paddings
  chatMin: boolean       // the person collapsed the chat
  chatForce: boolean     // the person reopened a squeezed chat
  busy: boolean          // the chat field has focus or a draft
  /** The height the person dragged the chat to (null: the design's size). See `planRightColumn`. */
  chatUser?: number | null
}

export interface RightColumnPlan {
  chatH: number
  squeezed: boolean      // the chat fell to its bar for room (not the person's choice)
  tight: boolean         // the Now card is capped and scrolls inside itself
  cap: number | null     // the Now card's max-height when tight
  /** The override is no longer needed (the room came back): forget it. */
  clearForce: boolean
  /** What the inspector and the chat share (the column minus the strip and the Now card), for the chat splitter's range. */
  room: number
}

/** The inspector keeps this much under a chat height the person set (the chat splitter's range, `split.ts`). */
const INSP_KEEP = 120

/**
 * The yield order of FINAL-DESIGN 3.2, as a pure function (mockup fitRight's arithmetic).
 * A chat height the person set (`chatUser`, the chat splitter) is drawn while the inspector keeps 120 px;
 * with less room it gives way as the design's size does: down to min(its height, 200), then the inspector to
 * its floor, then the bar (squeezed, never while busy or forced open). The room coming back gives it back.
 */
export function planRightColumn(m: RightColumnInput): RightColumnPlan {
  const room = m.colH - m.detH - m.nowNat
  const chatFull = Math.max(200, Math.min(300, m.colH * 0.32))
  const need = Math.min(160, m.inspC)
  const floor = m.inspC < 160 ? m.inspC : 96
  const want = m.chatUser ?? null
  const lo = want === null ? 200 : Math.min(want, 200)
  let chatH: number, squeezed = false
  if (m.chatMin) chatH = 46
  else if (want !== null) {
    if (room - want >= INSP_KEEP) chatH = want
    else if (room - lo >= floor) chatH = Math.max(lo, room - INSP_KEEP)
    else if (!m.busy && !m.chatForce) { chatH = 46; squeezed = true }
    else chatH = lo
  } else if (room - chatFull >= need) chatH = chatFull
  else if (room - 200 >= need) chatH = room - need
  else if (room - 200 >= floor) chatH = 200
  else if (!m.busy && !m.chatForce) { chatH = 46; squeezed = true }
  else chatH = 200
  const clearForce = !squeezed && m.chatForce && room - lo >= floor
  const tight = room - chatH < floor
  const cap = tight ? Math.max(106, Math.round(m.colH - m.detH - floor - chatH) - 14) : null
  return { chatH: Math.round(chatH), squeezed, tight, cap, clearForce, room: Math.round(room) }
}

/** `chatSize`: the height the person set with the chat splitter (null or absent: the design's size). */
export interface FitRightState { chatMin: boolean; chatForce: boolean; busy: boolean; chatSize?: number | null }

const CAP_KEYS = new WeakMap<Element, object>()

/**
 * Applies the plan to the right column (mockup fitRight): the chat's height moves on the column's
 * budget, the Now card's cap too. Returns the plan so the caller can store `squeezed` and `clearForce`.
 * `col` is `[data-aidlc-id="r-right"]`. Under 860 px (stacked) the column has no yield rules.
 * `landed` runs when the chat's height motion lands (at once when it does not move): the caller marks a
 * collapsing chat `min` only then (mockup lmFinish `__minPending`).
 * `snap`: the chat's height and the Now card's cap are set at once, nothing moves (the first fit after the
 * column mounts, as the mockup's synchronous first-paint fitRight; requests/A21.md item 28).
 */
export function fitRight(col: HTMLElement, paneWidth: number, st: FitRightState, engine: MotionEngine, landed?: () => void, snap = false): RightColumnPlan | null {
  const chat = col.querySelector<HTMLElement>(idSel('r-chat'))
  const nowEl = col.querySelector<HTMLElement>(idSel('r-now'))
  if (!chat) return null
  let key = nowEl ? CAP_KEYS.get(nowEl) : undefined
  if (nowEl && !key) { key = {}; CAP_KEYS.set(nowEl, key) }
  if (paneWidth < 860) {
    engine.drop(chat)
    chat.style.flex = ''
    if (nowEl && key) engine.cap(nowEl, null, key)
    col.classList.remove('aidlc-tight')
    return null
  }
  const det = col.querySelector<HTMLElement>(idSel('r-det'))
  const ic = col.querySelector<HTMLElement>(clsSel('insp-c'))
  const detFirst = det?.firstElementChild as HTMLElement | null | undefined
  const detH = det && detFirst && !engine.isEmptyPending(det) ? detFirst.offsetHeight : 0
  const nowIt = nowEl ? engine.itemOf(nowEl) : undefined
  const nowNat = (!nowEl ? 0 : nowEl.style.maxHeight ? nowEl.scrollHeight : nowIt && nowIt.mode === 'size' ? nowIt.tgt : nowEl.offsetHeight) + 14
  const plan = planRightColumn({ colH: col.clientHeight, detH, nowNat, inspC: (ic ? ic.offsetHeight : 0) + 30, chatMin: st.chatMin, chatForce: st.chatForce, busy: st.busy, chatUser: st.chatSize ?? null })
  engine.basis(chat, plan.chatH, landed, snap)
  if (nowEl && key) engine.cap(nowEl, plan.cap, key, snap)
  col.classList.toggle('aidlc-tight', plan.tight)
  return plan
}
