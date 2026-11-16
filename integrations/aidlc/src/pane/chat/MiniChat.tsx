/**
 * The mini chat (FINAL-DESIGN 5.10, MASTER-PLAN A.7; mockup `updateChat`, `sendChat`, `autoGrow` and the
 * `chatmin`, `jump`, `answer` handlers): the `MiniChat` region inside the shell's `[data-aidlc-id=r-chat]`
 * box, in the full-screen right column and, under 560 px, the bottom sheet. It is the pane's own compact
 * list and field; the host's conversation factory is never mounted, so the main composer keeps its draft,
 * its file picker and its mirror binding.
 *
 * Markup is the mockup's, in prefixed names (`mchat-h`, `orb sm`, `who`, `stw`, `last ell`, `unread`,
 * `mchat-bw`, `mchat-b`, `cm-tool`, `cm-you`, `cm-orch`, `caret`, `jump`, `mchat-f`, `mchat-in`, `send`,
 * `mchat-hint`; ids `mc-*` as `data-aidlc-id`). The box's own `min` class belongs to the shell (FullShell
 * after the first paint, Docked for the sheet); this component never sets it.
 *
 * Refusals: a message the chat does not send (a slash command, a busy main composer, files, an open question
 * the app answers in the main chat, no conversation) stays in the field; the line under it says why and one
 * always-mounted live region (`mc-say`) announces it.
 *
 * Streaming replies (P6-13, R2-4): the list is the mockup's polite log, so a row that arrives whole is read
 * by the log. While a reply streams the log ROOT is `aria-busy` (Chromium honours busy only there), also
 * for the commit that completes it, and is cleared in the next frame; the completed reply is then announced
 * once, whole, through `mc-say` (`announce.ts`), never chunk by chunk. A reply streams only while its run
 * does: the live host settles a partial whose turn ended, and for a host with `stopsWithRun` the replies
 * streaming when the orchestrator (the header's orb) became paused or finished are settled too, while a
 * reply of a newer turn streams as usual (`settle.ts`, requests/A20.md item 32).
 * Message text is plain text and inline code; a reply's markdown marks are taken out (`inlineRuns`).
 *
 * Real time (MASTER-PLAN D.1): the list re-renders only when the host's feed changes, and a row only when
 * its own item changed (keyed, memoised, the feed shares unchanged rows); typing re-renders the field
 * alone; scroll position and fades are read in scroll handlers, after commits and when the list box is
 * resized (a ResizeObserver, so a list shown again after `display:none` lands on the newest message), never
 * in render; scrolling never re-renders (the "Jump to latest" chip's `on` class is set on the element, as
 * the mockup does); no timers except the one-shot hides of the notice line and the live region's words.
 * Everything the chat draws that does not come from the person's own event in the field (the feed, its
 * interface state, the notice line, the live region's words, the log's busy flag) goes
 * through the pane's update gate, so it is part of the pane's one render of the frame (`gated.ts`,
 * `useFrameState`).
 */

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { NowView, PaneView } from '../model/index.js'
import { updateFade } from '../motion/fades.js'
import { useFrameState, useMotion } from '../motion/react.js'
import { Icon } from '../components/shell/Icon.js'
import type { MiniChatProps } from '../components/shell/regions.js'
import { aid, clsSel, cx, idSel } from '../styles/cls.js'
import { speakable, watchReplies, type ReplyWatch } from './announce.js'
import { useMiniChatContext } from './context.js'
import { useGated, type GatedHold } from './gated.js'
import { isCommand } from './send.js'
import { draftOf, setDraftOf, type MiniChatUi } from './state.js'
import { CHAT } from '../model/index.js'
import { autoGrow, growIfShown, inlineRuns, plainLine } from './text.js'
import { endStreams, streamingKeys } from './settle.js'
import type { MiniChatFeed, MiniChatHost, MiniChatItem } from './types.js'

/** Within this many px of the end the list counts as pinned to the newest message (mockup: 24). */
const STICK_PX = 24
/** How long a notice line under the field ("Attach files in the main chat" and the others) stays, in ms. */
export const REDIRECT_MS = 6000

/**
 * Why a message stayed in the field (or a file was not taken): the line under the field says it, in place
 * of the hint, as a status. `files`: a dropped or pasted file, or the main composer holds attachments.
 * `command`: a slash command. `busy`: the main composer is mid-command or its draft holds chips.
 * `question`: a question is open and the host answers it in the main chat (`answersQuestions` false).
 * `unavailable`: no conversation is connected.
 */
export type ChatNotice = 'files' | 'command' | 'busy' | 'question' | 'unavailable'
const NOTICE: Record<ChatNotice, { text: string; open: boolean }> = {
  files: { text: CHAT.attachElsewhere, open: true },
  command: { text: CHAT.commandElsewhere, open: true },
  busy: { text: CHAT.mainBusy, open: true },
  question: { text: CHAT.answerElsewhere, open: true },
  unavailable: { text: CHAT.noConversation, open: false },
}

/**
 * What the footer's live region (`mc-say`) says: a refusal's reason (`notice`) or a completed reply. `n`
 * keys the spoken node, so the same words said again are announced again. Stored with its session.
 */
interface Said { text: string; session: string; n: number; notice: boolean }

const ORB: Record<PaneView['chat']['orb'], string> = { running: 's-running', waiting: 's-waiting', paused: 's-paused', done: '' }
const EMPTY: readonly MiniChatItem[] = []

const NO_SUB = (): (() => void) => () => undefined
const micro: (fn: () => void) => void = typeof queueMicrotask === 'function' ? queueMicrotask : fn => { void Promise.resolve().then(fn) }

/** The compact approval or question row for the pane's Now card (A.7), or null. Stable while its words are. */
function useAskRow(now: NowView | null, on: boolean): MiniChatItem | null {
  const kind = on && now && (now.kind === 'approval' || now.kind === 'question') ? now.kind : null
  const title = kind ? now!.title : ''
  const key = kind ? now!.key : ''
  return useMemo(() => (kind ? { kind, key: `ask:${key}`, title, action: CHAT.review } : null), [kind, key, title])
}

function hasFiles(dt: DataTransfer | null): boolean {
  if (!dt) return false
  if (dt.files && dt.files.length > 0) return true
  const types = dt.types as unknown as readonly string[] | undefined
  if (types && Array.from(types).includes('Files')) return true
  const items = dt.items as unknown as ArrayLike<{ kind: string }> | undefined
  if (items) for (let i = 0; i < items.length; i++) if (items[i]!.kind === 'file') return true
  return false
}

export const MiniChat = memo(function MiniChat({ view, sheet }: MiniChatProps) {
  const { host, ui, sessionId } = useMiniChatContext()
  const gate = useMotion().gate
  const st = useGated(gate, ui.subscribe, ui.get, [ui, sessionId])
  // the host's feed; while the pane is hidden nothing new is drawn (MASTER-PLAN D.1, FINAL-DESIGN 11 item
  // 8): a change that arrived meanwhile is drawn once on return (the return render re-reads it here)
  const readFeed = useCallback((): MiniChatFeed | null => (host ? host.get() : null), [host])
  const subFeed = useMemo(() => (host ? (fn: () => void) => host.subscribe(fn) : NO_SUB), [host])
  const hold = useMemo<GatedHold>(() => ({ held: () => !ui.visible, resume: fn => ui.onVisible(fn) }), [ui])
  const feed = useGated(gate, subFeed, readFeed, [host, ui.shows], hold)
  const min = sheet ? (st.personMin ?? true) : st.personMin === true || st.squeezed
  const ask = useAskRow(view.now, host?.approvalRows ?? true)
  // a reply stops streaming once the run it belongs to stopped (requests/A20.md item 32): for a host that
  // follows the run (the app), the replies that were streaming when the orchestrator became paused or
  // finished draw no caret and hold no busy log, even when the conversation never published their turn's
  // end. They are taken at the render where the run stops (at mount when it already has, and again for
  // another conversation or a log that finishes loading); a reply of a newer turn sent meanwhile (a
  // follow-up after the run finished, a message to a paused orchestrator) streams with its caret as the
  // mockup's does. Cleared once the run goes on. (The fixture follows the mockup's own typing.)
  const stopped = host?.stopsWithRun === true && (view.chat.orb === 'paused' || view.chat.orb === 'done')
  const fed = feed?.items ?? EMPTY
  const source = feed === null ? null : feed.source === undefined ? '' : feed.source
  // `fed` is read only when the run stops or the conversation changes, on purpose
  const stoppedKeys = useMemo(() => (stopped ? streamingKeys(fed) : null), [stopped, host, sessionId, source]) // eslint-disable-line react-hooks/exhaustive-deps
  const base = useMemo(() => (stoppedKeys !== null ? endStreams(fed, stoppedKeys) : fed), [fed, stoppedKeys])
  const items = useMemo(() => (ask && !base.some(i => i.kind === ask.kind) ? [...base, ask] : base), [base, ask])
  const last = feed?.last ?? CHAT.noMessages

  // the run dot: a new orchestrator message while the chat is its bar; cleared once it is open. A change
  // between two feeds of the same host, session and loaded source counts. The first loaded feed (after
  // mount, a session or scenario switch, a log that finishes loading) is the baseline: history the pane
  // opens with lights nothing (FINAL-DESIGN 5.10; mockup finished, kit, paused, held, stale and question
  // replay before the skeleton, while `chatMin` is still false). One exception: at the pane's start
  // (`ui.takeStart`) a sheet whose first loaded feed says its messages were replayed while the sheet was
  // its bar (`startUnread`, set only by the harness fixture for the mockup's `at=` replay of a live
  // scenario after `buildSkeleton`, line 2496, where `say()` lights the dot) takes them as arrived. The
  // pane may draw its first commit as the sheet and swap to the right column in the same task (its first
  // width measure, before paint): that check waits a microtask and is dropped by a chat that was unmounted
  // or is no longer the sheet by then, so a right column never inherits the sheet's dot.
  const newest = useMemo(() => { for (let i = items.length - 1; i >= 0; i--) { const it = items[i]!; if (it.kind === 'assistant') return it.key } return null }, [items])
  const startUnread = feed?.startUnread === true
  const seen = useRef<{ host: MiniChatHost | null; sessionId: string; source: string | null; newest: string | null } | null>(null)
  const drawnAs = useRef<boolean | null>(null)   // `sheet` as drawn; null once unmounted
  useLayoutEffect(() => { drawnAs.current = sheet; return () => { drawnAs.current = null } }, [sheet])
  useLayoutEffect(() => ui.chatMounted(), [ui])
  useEffect(() => {
    const was = seen.current
    seen.current = { host, sessionId, source, newest }
    const same = was !== null && was.host === host && was.sessionId === sessionId && was.source !== null && was.source === source
    if (was !== null && same) { if (newest !== was.newest && newest !== null) ui.arrived(sheet); return }
    // the dot needs an orchestrator message as well: the mockup's say() is the only thing that lights it
    if (source === null || !ui.takeStart() || !sheet || !startUnread || newest === null) return
    micro(() => { if (drawnAs.current === true) ui.arrived(true) })
  }, [host, sessionId, source, newest, sheet, startUnread, ui])
  useEffect(() => { if (!min && st.unread) ui.seen() }, [min, st.unread, ui])

  // the line under the field when something was not taken (no intake is registered: nothing is attached)
  // (set from events, an effect and a timer: drawn in the pane's render of the frame). It is stored with the
  // session it was raised in and drawn only under that session's field: the render that switches sessions
  // already shows the new field without the old line (the state itself is cleared in the effect below,
  // through the gate, a frame later)
  const [notice, setNotice] = useFrameState<{ n: ChatNotice; session: string } | null>(gate, null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // what the live region says (a refusal's reason or a completed reply), emptied after REDIRECT_MS so a
  // screen reader in browse mode never meets an old line; drawn in the pane's render of the frame too
  const [said, setSaid] = useFrameState<Said | null>(gate, null)
  const saidTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saidN = useRef(0)
  const speak = useCallback((text: string, isNotice: boolean) => {
    if (saidTimer.current !== null) clearTimeout(saidTimer.current)
    setSaid({ text, session: sessionId, n: ++saidN.current, notice: isNotice })
    saidTimer.current = setTimeout(() => { saidTimer.current = null; setSaid(null) }, REDIRECT_MS)
  }, [setSaid, sessionId])
  const hush = useCallback(() => {
    if (saidTimer.current !== null) { clearTimeout(saidTimer.current); saidTimer.current = null }
    setSaid(null)
  }, [setSaid])
  const showNotice = useCallback((n: ChatNotice | null) => {
    if (noticeTimer.current !== null) { clearTimeout(noticeTimer.current); noticeTimer.current = null }
    setNotice(n === null ? null : { n, session: sessionId })
    if (n !== null) {
      noticeTimer.current = setTimeout(() => { noticeTimer.current = null; setNotice(null) }, REDIRECT_MS)
      speak(NOTICE[n].text, true)
    } else setSaid(p => (p !== null && p.notice ? null : p))   // a reply being announced is left to finish
  }, [setNotice, setSaid, speak, sessionId])
  useEffect(() => () => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
    if (saidTimer.current !== null) clearTimeout(saidTimer.current)
  }, [])
  // a line about one session's message never stays on another's field: the switch drops its timer and state
  const noticeSession = useRef(sessionId)
  useEffect(() => { if (noticeSession.current !== sessionId) { noticeSession.current = sessionId; showNotice(null); hush() } }, [sessionId, showNotice, hush])
  const shownNotice = notice !== null && notice.session === sessionId ? notice.n : null
  const shownSaid = said !== null && said.session === sessionId ? said : null

  // a reply that streamed is announced once, whole, when it completes (the log root is busy meanwhile,
  // `Body`); history, another conversation and a reply that arrived complete are not (the log reads those)
  const replies = useRef<ReplyWatch | null>(null)
  useEffect(() => {
    const r = watchReplies(replies.current, source === null ? null : [host, sessionId, source], base)
    replies.current = r.watch
    if (r.done === null) return
    const words = speakable(r.done.text)
    if (words !== '') speak(words, false)
  }, [base, host, sessionId, source, speak])
  const onDragOver = useCallback((e: DragEvent) => { if (hasFiles(e.dataTransfer)) e.preventDefault() }, [])
  const onDrop = useCallback((e: DragEvent) => { if (!hasFiles(e.dataTransfer)) return; e.preventDefault(); e.stopPropagation(); showNotice('files') }, [showNotice])
  const onPaste = useCallback((e: ClipboardEvent) => { if (!hasFiles(e.clipboardData)) return; e.preventDefault(); e.stopPropagation(); showNotice('files') }, [showNotice])
  const zone = useMemo<Zone>(() => ({ onDragOver, onDrop, onPaste }), [onDragOver, onDrop, onPaste])

  const pin = useRef<() => void>(() => undefined)
  const onToggle = useCallback(() => { ui.toggle(sheet) }, [ui, sheet])
  const openInChat = useCallback(() => { host?.openInChat() }, [host])
  // in the app an open question holds the main chat's composer seat and the run waits for its answer: a
  // message from here would only be queued, so the field keeps it and points there (the fixture answers)
  const questionOpen = view.now?.kind === 'question' && host?.answersQuestions === false

  return (
    <>
      <Header orb={view.chat.orb} status={view.chat.status} last={last} unread={st.unread} min={min} onToggle={onToggle} zone={zone} />
      <Body items={items} min={min} sheet={sheet} ui={ui} pin={pin} openInChat={openInChat} zone={zone} />
      <Footer key={sessionId} sessionId={sessionId} host={host} ui={ui} sheet={sheet} open={!min} pin={pin} questionOpen={questionOpen} notice={shownNotice} said={shownSaid} showNotice={showNotice} openInChat={openInChat} zone={zone} />
    </>
  )
})

interface Zone { onDragOver: (e: DragEvent) => void; onDrop: (e: DragEvent) => void; onPaste: (e: ClipboardEvent) => void }

/* ------------------------------------------------------------------ header (40 px; the 46 px bar when collapsed) */

const Header = memo(function Header({ orb, status, last, unread, min, onToggle, zone }: { orb: PaneView['chat']['orb']; status: string; last: string; unread: boolean; min: boolean; onToggle: () => void; zone: Zone }) {
  // the bar's one line: the last reply as plain text (no backticks, no markdown marks, lines joined)
  const line = useMemo(() => plainLine(last), [last])
  return (
    <div className={cx('mchat-h')} {...zone}>
      <span className={cx('orb sm', ORB[orb])} {...aid('mc-orb')}><Icon name="orch" size={12} sw={1.6} /></span>
      <span className={cx('who')}>{CHAT.orchestrator}</span>
      <span className={cx('muted stw')} {...aid('mc-st')} style={{ fontSize: 12 }}>{status}</span>
      <span className={cx('last ell')} {...aid('mc-last')}>{line}</span>
      <i className={cx('unread', unread && 'on')} {...aid('mc-unread')} role="img" aria-label={unread ? CHAT.newMessage : undefined} aria-hidden={unread ? undefined : true} />
      <span className={cx('sp')} />
      <button type="button" className={cx('iconbtn sm')} data-act="chatmin" {...aid('mc-min')} aria-label={min ? CHAT.expand : CHAT.collapse} aria-expanded={!min} onClick={onToggle}>
        <Icon name={min ? 'up' : 'down'} size={14} />
      </button>
    </div>
  )
})

/* ------------------------------------------------------------------ the list */

/** Message lines; `marks`: take the light markdown of a reply out (the person's own words keep theirs). */
function Lines({ text, marks }: { text: string; marks: boolean }): ReactNode {
  const lines = text.split('\n')
  return <>{lines.map((l, i) => <LinePart key={i} text={l} br={i > 0} marks={marks} />)}</>
}
function LinePart({ text, br, marks }: { text: string; br: boolean; marks: boolean }): ReactNode {
  return <>{br && <br />}{inlineRuns(text, marks).map((r, i) => (r.code ? <code key={i}>{r.text}</code> : r.text))}</>
}

const OpenLink = memo(function OpenLink({ onOpen }: { onOpen: () => void }) {
  return <>{' '}<button type="button" className={cx('link')} data-act="openchat" onClick={onOpen}>{CHAT.openInChat}</button></>
})

const Row = memo(function Row({ item, onReview, openInChat }: { item: MiniChatItem; onReview: () => void; openInChat: () => void }) {
  switch (item.kind) {
    case 'tool':
      // a finished call's dot has no class (mockup `<i></i>`): no `class=""` attribute either
      return <div className={cx('cm-tool')} data-key={item.key}><i className={cx(item.status === 'running' && 'run', item.status === 'failed' && 'bad') || undefined} />{item.summary !== '' ? `${item.name} ${item.summary}` : item.name}</div>
    case 'user':
      return <div className={cx('cm-you')} data-key={item.key}><Lines text={item.text} marks={false} />{item.rich === true && <OpenLink onOpen={openInChat} />}{item.queued && <span className={cx('q')}>{CHAT.queued}</span>}</div>
    case 'assistant':
      // a streaming reply holds the whole log busy (`Body`): busy on a row is ignored by Chromium (R2-4)
      return <div className={cx('cm-orch', item.old && 'old')} data-key={item.key}><Lines text={item.text} marks />{item.streaming && <span className={cx('caret')} aria-hidden="true" />}{item.rich === true && !item.streaming && <OpenLink onOpen={openInChat} />}</div>
    case 'approval':
    case 'question':
      return <div className={cx('cm-tool cm-ask')} data-key={item.key}><i className={cx('wait')} /><span className={cx('t')}>{item.title}</span><button type="button" className={cx('link')} data-act="review" onClick={onReview}>{item.action}</button></div>
  }
})

/** "Review": the Now card takes focus (its first enabled action), the sheet makes way. */
function focusNow(from: HTMLElement | null, sheet: boolean, ui: MiniChatUi): void {
  const root = from?.closest(clsSel('root')) ?? from?.ownerDocument.body ?? null
  const now = root?.querySelector<HTMLElement>(idSel('r-now'))
  if (!now) return
  if (sheet && !ui.sheetMin) ui.toggle(true)
  now.scrollIntoView?.({ block: 'nearest' })
  const target = now.querySelector<HTMLElement>('button:not([disabled]),a[href]') ?? now
  target.focus({ preventScroll: true })
}

/** The chip's shown class (`.jump.on`). */
const ON = cx('on')

const Body = memo(function Body({ items, min, sheet, ui, pin, openInChat, zone }: { items: readonly MiniChatItem[]; min: boolean; sheet: boolean; ui: MiniChatUi; pin: { current: () => void }; openInChat: () => void; zone: Zone }) {
  const box = useRef<HTMLDivElement>(null)
  const jumpEl = useRef<HTMLButtonElement>(null)
  // the log root is busy while a reply streams, so no chunk is read as a fragment (Chromium honours busy
  // only on a live region's root, IA2 `container-busy`; P6-13, R2-4). It stays busy in the commit that
  // completes the reply (`held` still says streaming there), so the last words are held as well, and is
  // cleared by the next frame's render; the whole reply is then said by the footer's live region. The
  // attribute is absent otherwise (not "false"), so the markup of a quiet list is the mockup's.
  const streaming = useMemo(() => items.some(i => i.kind === 'assistant' && i.streaming), [items])
  const [held, setHeld] = useFrameState(useMotion().gate, streaming)
  useLayoutEffect(() => { setHeld(streaming) }, [streaming, setHeld])
  const busy = streaming || held
  // pinned to the newest message unless the person scrolled up (read on scroll only, never in render)
  const near = useRef(true)
  // "Jump to latest" shows by its `on` class, set on the element (mockup updateChat/onscroll): scrolling
  // and a message arriving while the person reads older lines never re-render anything
  const setJump = useCallback((on: boolean) => { jumpEl.current?.classList.toggle(ON, on) }, [])
  const toEnd = useCallback(() => {
    const b = box.current
    if (!b) return
    b.scrollTop = b.scrollHeight
    near.current = true
    setJump(false)
    updateFade(b, true)
  }, [setJump])
  pin.current = toEnd
  const onScroll = useCallback(() => {
    const b = box.current
    if (!b) return
    const isNear = b.scrollHeight - b.scrollTop - b.clientHeight < STICK_PX
    near.current = isNear
    setJump(!isNear)
    updateFade(b, true)
  }, [setJump])
  // a new or longer message: stay at the newest, or offer "Jump to latest" (mockup updateChat)
  useLayoutEffect(() => {
    const b = box.current
    if (!b) return
    if (near.current) b.scrollTop = b.scrollHeight
    else setJump(true)
    updateFade(b, true)
  }, [items, setJump])
  // opened from its bar: the newest message is in view (mockup chatmin)
  const wasMin = useRef(min)
  useLayoutEffect(() => { if (wasMin.current && !min) toEnd(); wasMin.current = min }, [min, toEnd])
  // the box's `min` class belongs to the shell, whose layout effect runs after this one: while it is set the
  // list is display:none and setting scrollTop does nothing. When the box is shown again (or resized), a
  // list that was pinned lands on the newest message, as the mockup's chatmin does after updateChat.
  // The field growing from one to five lines resizes this box too: a pinned list stays at the newest
  // message (FINAL-DESIGN 5.10), where the mockup's autoGrow leaves scrollTop as it was and the newest line
  // ends up under the field (a recorded deviation, requests/A21.md item 27); a list the person scrolled up
  // is left where it is.
  useLayoutEffect(() => {
    const b = box.current
    const RO = (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!b || typeof RO !== 'function') return
    const ro = new RO(() => {
      if (near.current) b.scrollTop = b.scrollHeight
      updateFade(b, true)
    })
    ro.observe(b)
    return () => { ro.disconnect() }
  }, [])
  const onReview = useCallback(() => { focusNow(box.current, sheet, ui) }, [sheet, ui])
  return (
    <div className={cx('mchat-bw')} {...zone}>
      <div ref={box} className={cx('mchat-b')} {...aid('mc-b')} role="log" aria-live="polite" aria-busy={busy ? true : undefined} aria-label={CHAT.label} data-window-drag-exclude="" onScroll={onScroll}>
        {items.map(it => <Row key={it.key} item={it} onReview={onReview} openInChat={openInChat} />)}
      </div>
      <button ref={jumpEl} type="button" className={cx('jump')} data-act="jump" {...aid('mc-jump')} onClick={toEnd}>{CHAT.jump}</button>
    </div>
  )
})

/* ------------------------------------------------------------------ the field */

/**
 * Escape in the field: focus moves to the chat header's collapse button (`mc-min`, in the same box: the
 * chat's fragment sits directly inside the shell's `r-chat` box, the form's parent), which keeps the
 * person inside the chat with a visible focus ring; the next Tab returns to the list and the field.
 */
function leaveField(t: HTMLTextAreaElement): void {
  const btn = t.form?.parentElement?.querySelector<HTMLElement>(idSel('mc-min')) ?? null
  if (btn) btn.focus({ preventScroll: true })
  if (t.ownerDocument.activeElement === t) t.blur()
}

interface FooterProps {
  sessionId: string; host: MiniChatHost | null; ui: MiniChatUi; sheet: boolean
  /** The chat shows its body (not its bar). */
  open: boolean
  pin: { current: () => void }; questionOpen: boolean; notice: ChatNotice | null
  /** What the live region says now (a refusal's reason or a completed reply), or nothing. */
  said: { text: string; n: number } | null
  showNotice: (n: ChatNotice | null) => void; openInChat: () => void; zone: Zone
}

const Footer = memo(function Footer({ sessionId, host, ui, sheet, open, pin, questionOpen, notice, said, showNotice, openInChat, zone }: FooterProps) {
  // the field's own draft, per session, kept across updates, collapse and leaving full screen
  const [draft, setDraftState] = useState(() => draftOf(sessionId))
  const draftRef = useRef(draft)
  const ta = useRef<HTMLTextAreaElement>(null)
  const focused = useRef(false)
  const fieldId = useId()
  const setDraft = useCallback((v: string) => {
    draftRef.current = v
    setDraftOf(sessionId, v)
    setDraftState(v)
    ui.setBusy(focused.current || v.trim() !== '')
  }, [sessionId, ui])

  // the field's height follows its text (one to five lines), also for a draft restored on mount
  useLayoutEffect(() => { const t = ta.current; if (t) autoGrow(t) }, [draft])
  // the field shown (the sheet opened from its bar, the right column reopened, a squeeze lifting, a session
  // switch into an open chat, full screen entered with the person's collapse remembered and then reopened):
  // measured again, as the mockup's updateChat runs autoGrow synchronously whenever it draws the chat. The
  // field may mount while its box is the bar (display:none), where there is no height to read, so the mount
  // measure leaves one line (28 px) whatever the draft holds; a height taken in any state before the box was
  // shown is replaced here (A21-p4-r3: the sheet drew 34 px where the mockup draws 28). Only a rendered field
  // is measured, so a held multi-line draft is never shrunk under display:none.
  // Who removes `min` differs: Docked in its render (this commit's DOM, so the `open` layout effect below
  // measures before paint), FullShell in its own layout pass, after this component's layout effects. A
  // passive effect would be too late there: for a gate-driven (rAF) commit React runs passive effects after
  // paint, so one frame would show 28 px before the field jumps to its lines. Instead a MutationObserver on
  // the box's class runs `growIfShown` as a microtask after the whole commit (FullShell's layout pass
  // included) and before paint, whoever removes `min` and whenever. It changes only the field's own height,
  // so it cannot raise a ResizeObserver loop error.
  useLayoutEffect(() => { if (open) growIfShown(ta.current) }, [open])
  useLayoutEffect(() => {
    const t = ta.current
    const box = t?.closest(idSel('r-chat'))
    const MO = t?.ownerDocument.defaultView?.MutationObserver
    if (!t || !box || typeof MO !== 'function') return
    const mo = new MO(() => { growIfShown(t) })
    mo.observe(box, { attributes: true, attributeFilter: ['class'] })
    return () => { mo.disconnect() }
  }, [])
  // a keystroke (or a sent message clearing the field) is a commit of this field alone: the gate counts it,
  // so a stream chunk or the sent message's echo arriving in the same frame is drawn in the next one (D.1)
  const gate = useMotion().gate
  useLayoutEffect(() => { gate.committed() }, [gate, draft])
  // busy follows the held draft from mount. On unmount in the same session (leaving full screen, or crossing
  // 560 px between the right column and the sheet) focus is gone but the draft is kept: busy stays what the
  // held draft says, as `MiniChatUi`'s constructor and `setSession` set it, so the field mounted again finds
  // the right yield state in its first layout (FINAL-DESIGN 3.2: a held draft never yields, not even for a
  // frame). After a session switch the pane has already adopted the new session's draft and this field is
  // the old session's: it leaves `busy` alone.
  useLayoutEffect(() => {
    ui.setBusy(draftRef.current.trim() !== '')
    return () => { if (ui.sessionId === sessionId) ui.setBusy(draftOf(sessionId).trim() !== '') }
  }, [ui, sessionId])

  // a refused send keeps the text and says why under the field; a slash command is never sent from here,
  // nor is a message while the app waits for a question's answer in the main chat
  const send = useCallback(() => {
    const v = draftRef.current
    if (v.trim() === '') return
    if (questionOpen) { showNotice('question'); return }
    if (isCommand(v)) { showNotice('command'); return }
    const r = host ? host.send(v) : { ok: false as const, reason: 'unavailable' as const }
    if (r.ok) { setDraft(''); showNotice(null); pin.current(); return }
    if (r.reason !== 'empty') showNotice(r.reason)
  }, [host, questionOpen, setDraft, pin, showNotice])

  // "Answer in chat" (harness, full screen): the chat opens (through the gate, in the pane's next render),
  // then the field takes focus once that commit has drawn the box open. The shell removes the box's `min`
  // class in its own layout pass, which runs after this component's, so the focus waits for the passive
  // effect of the commit that opened it (a field under `display:none` cannot take focus).
  const wantFocus = useRef(false)
  const openRef = useRef(open)
  openRef.current = open
  useEffect(() => {
    if (!host?.onFocusRequest) return
    return host.onFocusRequest(() => {
      ui.reveal(sheet)
      if (openRef.current) { wantFocus.current = false; ta.current?.focus(); return }
      wantFocus.current = true
    })
  }, [host, ui, sheet])
  useEffect(() => { if (open && wantFocus.current) { wantFocus.current = false; ta.current?.focus() } }, [open])
  const onChange = useCallback((e: { target: HTMLTextAreaElement }) => { setDraft(e.target.value) }, [setDraft])
  const onFocus = useCallback(() => { focused.current = true; ui.setBusy(true) }, [ui])
  const onBlur = useCallback(() => { focused.current = false; ui.setBusy(draftRef.current.trim() !== '') }, [ui])
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); return }
    // Escape leaves the field; the pane's own Escape order never sees it (FINAL-DESIGN 5.10, 13). Focus goes
    // to the chat's own header button rather than to the document body (P6-14: a bare blur sent the next
    // Tab back to the top of the app); a bare blur only if that button is not there
    if (e.key === 'Escape') { e.preventDefault(); leaveField(e.currentTarget) }
  }, [send])
  const onSubmit = useCallback((e: FormEvent) => { e.preventDefault(); send() }, [send])

  return (
    <form className={cx('mchat-f')} {...aid('mc-f')} onSubmit={onSubmit} {...zone}>
      <div className={cx('mchat-in')}>
        <label className={cx('sr')} htmlFor={fieldId}>{CHAT.placeholder}</label>
        <textarea ref={ta} id={fieldId} {...aid('mc-t')} rows={1} placeholder={CHAT.placeholder} value={draft} onChange={onChange} onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown} />
        <button type="submit" className={cx('send')} aria-label={CHAT.send} {...aid('mc-send')} disabled={draft.trim() === ''}><Icon name="send" size={14} sw={2} /></button>
      </div>
      {notice !== null
        ? <div className={cx('mchat-hint')} data-notice={notice}>{NOTICE[notice].text}{NOTICE[notice].open && <>{' '}<button type="button" className={cx('link')} data-act="openchat" onClick={openInChat}>{CHAT.openInChat}</button></>}</div>
        : <div className={cx('mchat-hint')}>{CHAT.hint}</div>}
      {/* one live region, mounted for the field's life, so the reason a message was kept and a completed reply
          are announced (a region whose role arrives together with its text is often not); the visible line
          has no role. The spoken node is keyed, so the same words said again are announced again */}
      <span className={cx('sr')} {...aid('mc-say')} role="status" aria-live="polite">{said !== null && <span key={said.n}>{said.text}</span>}</span>
    </form>
  )
})
