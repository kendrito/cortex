/**
 * The mini chat's interface state (mockup `state.chatMin`, `chatMinSet`, `chatForce`, `squeezed`, `unread`,
 * FINAL-DESIGN 3.2 and 5.10), held outside React so the pane re-renders only when what the layout reads
 * changes (`chatMin`, `chatForce`, `busy` for the right column's yield order, and the sheet's collapse),
 * never for a keystroke, a squeeze or the unread dot.
 *
 * - Only a collapse the person made is remembered, per session (`personMin`; null until the person chose).
 *   The full-screen right column starts open, the narrow sheet (under 560 px) starts as its 46 px bar.
 * - `squeezed`: fitRight dropped the chat to its bar for room (never stored as the person's choice); it
 *   reopens by itself when the room is back. `chatForce`: the person reopened a squeezed chat, so fitRight
 *   leaves it open until the room is back.
 * - `busy`: the field has focus or a draft; fitRight never drops the chat to its bar then.
 * - `unread`: an orchestrator message arrived while the chat was a bar (the run dot); cleared once it is open.
 *   History the pane opens with is not new. Only a first loaded feed that says it was replayed while the
 *   narrow sheet was its bar (`MiniChatFeed.startUnread`, the harness's `at=` boot) counts as arrived
 *   (`takeStart`), unless the pane was drawn without a chat first.
 * - `visible`: while the pane is hidden the chat holds what it drew; it catches up once on return.
 * Readers take this state through the pane's update gate (`gated.ts`), so a change made from an effect, a
 * timer or another component's layout pass is drawn in the pane's one render of the frame (D.1).
 * The drafts live here too (per session, in memory only), so a draft survives updates, collapse, leaving
 * full screen and coming back.
 */

import type { FitRightState } from '../motion/fit.js'

export interface ChatUiState {
  personMin: boolean | null
  chatForce: boolean
  squeezed: boolean
  busy: boolean
  unread: boolean
}

/** What the pane's layouts read: the right column's yield state and the sheet's collapse. */
export interface ChatPaneState { chatState: FitRightState; sheetMin: boolean }

const STORE_KEY = 'aidlc-chat-min:'
/** The person's collapse per session (memory first; sessionStorage when the page allows it). */
const prefs = new Map<string, boolean>()
/** The field's draft per session (memory only: never written anywhere). */
const drafts = new Map<string, string>()

interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
function storage(): KV | null {
  try { return (globalThis as { sessionStorage?: KV }).sessionStorage ?? null } catch { return null }
}
function readPref(sessionId: string): boolean | null {
  const m = prefs.get(sessionId)
  if (m !== undefined) return m
  try { const v = storage()?.getItem(STORE_KEY + sessionId); return v === '1' ? true : v === '0' ? false : null } catch { return null }
}
function writePref(sessionId: string, min: boolean): void {
  prefs.set(sessionId, min)
  try { storage()?.setItem(STORE_KEY + sessionId, min ? '1' : '0') } catch { /* private mode: memory only */ }
}

export function draftOf(sessionId: string): string { return drafts.get(sessionId) ?? '' }
export function setDraftOf(sessionId: string, text: string): void { if (text === '') drafts.delete(sessionId); else drafts.set(sessionId, text) }

/** Tests: forget every remembered collapse and draft. */
export function resetChatMemory(): void { prefs.clear(); drafts.clear() }

export class MiniChatUi {
  private st: ChatUiState
  private paneSnap: ChatPaneState
  private readonly listeners = new Set<() => void>()
  private readonly visListeners = new Set<() => void>()
  sessionId: string
  /** The pane is drawn (its tab shown, the document visible): a hidden pane draws nothing new (D.1). */
  visible = true

  constructor(sessionId: string) {
    this.sessionId = sessionId
    this.st = { personMin: readPref(sessionId), chatForce: false, squeezed: false, busy: draftOf(sessionId).trim() !== '', unread: false }
    this.paneSnap = this.makePane()
  }

  readonly subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  readonly get = (): ChatUiState => this.st
  readonly pane = (): ChatPaneState => this.paneSnap

  /** The person's collapse of the full-screen right column (open unless the person collapsed it). */
  get wideMin(): boolean { return this.st.personMin === true }
  /** The narrow sheet's collapse (a bar unless the person opened it). */
  get sheetMin(): boolean { return this.st.personMin ?? true }
  /** What the chat shows now: its bar or its body. */
  shownMin(sheet: boolean): boolean { return sheet ? this.sheetMin : this.wideMin || this.st.squeezed }

  /**
   * The foreground session changed: its own remembered collapse, nothing transient carried over, and
   * `busy` from that session's held draft (its field mounts fresh, without focus; FINAL-DESIGN 3.2: a held
   * draft never yields), so the first layout of the new session already has the right yield state.
   * `notify` false: the pane adopts the session in its own render (`useMiniChat`), where no listener may
   * run; the gated readers re-read because their session changed.
   */
  setSession(sessionId: string, notify = true): void {
    if (sessionId === this.sessionId) return
    this.sessionId = sessionId
    this.fresh = false
    this.set({ personMin: readPref(sessionId), chatForce: false, unread: false, busy: draftOf(sessionId).trim() !== '' }, notify)
  }

  /** The collapse chevron (mockup `chatmin`). */
  toggle(sheet: boolean): void {
    if (sheet) {
      const min = !this.sheetMin
      writePref(this.sessionId, min)
      this.set({ personMin: min, ...(min ? {} : { unread: false }) })
      return
    }
    if (this.wideMin || this.st.squeezed) {
      writePref(this.sessionId, false)
      this.set({ personMin: false, chatForce: this.st.squeezed ? true : this.st.chatForce, unread: false })
    } else {
      writePref(this.sessionId, true)
      this.set({ personMin: true, chatForce: false })
    }
  }

  /**
   * The full-screen chat splitter (FullShell, owner request 2026-11-15): a drag under 120 px is the person's
   * collapse, a drag back up (or Enter on the splitter) opens it, a squeezed chat forced open as by the chevron.
   */
  readonly setWideMin = (min: boolean): void => {
    if (min) {
      if (this.wideMin) return
      writePref(this.sessionId, true)
      this.set({ personMin: true, chatForce: false })
      return
    }
    if (!this.wideMin && !this.st.squeezed) return
    writePref(this.sessionId, false)
    this.set({ personMin: false, chatForce: this.st.squeezed ? true : this.st.chatForce, unread: false })
  }

  /** "Answer in chat" or a refused send: the chat opens (a squeezed one is forced open) before the field takes focus. */
  reveal(sheet: boolean): void {
    if (!this.shownMin(sheet)) return
    writePref(this.sessionId, false)
    this.set(sheet ? { personMin: false, unread: false } : { personMin: false, chatForce: true, squeezed: false, unread: false })
  }

  /** FullShell's fit result (mockup setSq): the room came back clears the person's override. */
  readonly squeeze = (squeezed: boolean, clearForce: boolean): void => {
    this.set({ squeezed, ...(clearForce ? { chatForce: false } : {}) })
  }

  setBusy(busy: boolean): void { this.set({ busy }) }

  /**
   * The pane is hidden or shown. Set in the pane's render (no listener runs), so the chat's own render in
   * the same pass already knows; `resume()` after that commit asks for a catch-up of what was missed.
   */
  setVisible(visible: boolean): void {
    if (visible && !this.visible) this.shows++
    this.visible = visible
  }
  /** Counts the returns from hidden: a reader keyed on it re-reads in the render that shows the pane again. */
  shows = 0
  /** After a commit that drew the pane: readers that missed a change while it was hidden catch up (through the gate). */
  resume(): void { if (this.visible) for (const fn of [...this.visListeners]) fn() }
  onVisible(fn: () => void): () => void { this.visListeners.add(fn); return () => { this.visListeners.delete(fn) } }

  /** A new orchestrator message arrived: the run dot when the chat is a bar. */
  arrived(sheet: boolean): void { if (this.shownMin(sheet)) this.set({ unread: true }) }
  seen(): void { this.set({ unread: false }) }

  /**
   * The pane's start. True until the first loaded feed is taken (`takeStart`), the pane draws a commit
   * without a mini chat (the docked pane, a whole-pane screen: the mockup lights the dot only in full
   * screen, and beside the docked pane the person reads those messages in the main chat) or the foreground
   * session switches (decision 8: a switch is not a new message). The chat lights the dot from it only when
   * that first feed has `startUnread` (mockup boot with `at=` on a live scenario: the run is replayed after
   * the skeleton made the narrow sheet its bar, and `say()` lights the dot for every orchestrator message
   * that lands then); any other first feed is the baseline.
   */
  private fresh = true
  private chats = 0
  /** A mini chat was mounted (its layout effect); the returned function is its unmount. */
  chatMounted(): () => void { this.chats++; return () => { this.chats-- } }
  /** After each of the pane's commits (its layout effect runs after its children's): one drawn without a chat ends the start. */
  paneDrawn(): void { if (this.chats === 0) this.fresh = false }
  /** The first loaded feed is taken as the baseline: whether the pane is still at its start (true at most once). */
  takeStart(): boolean { const s = this.fresh; this.fresh = false; return s }

  private set(patch: Partial<ChatUiState>, notify = true): void {
    let changed = false
    for (const k of Object.keys(patch) as (keyof ChatUiState)[]) if (!Object.is(this.st[k], patch[k])) { changed = true; break }
    if (!changed) return
    this.st = { ...this.st, ...patch }
    const p = this.makePane()
    const c = this.paneSnap.chatState
    if (p.sheetMin !== this.paneSnap.sheetMin || p.chatState.chatMin !== c.chatMin || p.chatState.chatForce !== c.chatForce || p.chatState.busy !== c.busy) this.paneSnap = p
    if (notify) for (const fn of [...this.listeners]) fn()
  }

  private makePane(): ChatPaneState {
    return { chatState: { chatMin: this.wideMin, chatForce: this.st.chatForce, busy: this.st.busy }, sheetMin: this.sheetMin }
  }
}
