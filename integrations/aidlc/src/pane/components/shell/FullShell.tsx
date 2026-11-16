/**
 * The full-screen frame (FINAL-DESIGN 3.2; mockup buildSkeleton, full branch, and renderFull): the
 * header band (title and meta, the track, the stats and the plan-column toggle), then the plan column,
 * the map area and the right column (detection strip, Now card, inspector, mini chat). The columns'
 * contents come from the map, inspector, plan-column and chat packages through slots, so the full-screen
 * layout (A08c) can compose this frame or replace it. The right column is one motion column and yields in
 * the order of FINAL-DESIGN 3.2 (fitRight). Also the full-screen loading screen (spec 9: one centred column).
 *
 * Resizable panels (owner request 2026-11-15, DEVIATIONS row 133; `split.ts`, `Splitter.tsx`): from 860 px a
 * splitter on the map's right border sizes the right column and one above the mini chat sizes the chat;
 * from 1180 px a third on the plan column's border sizes the plan column. The column widths are drawn as
 * the grid's `--aidlc-lw` / `--aidlc-rw`, clamped to the pane's width in every render (a narrower window
 * clamps, a wider one gives the person's size back); the map box, its seats and the timeline follow through
 * their own size observers, as on a window resize. The chat's height goes to fitRight as `chatSize`, which
 * draws it while there is room and still squeezes it when there is none. No splitter under 860 px.
 */

import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SHELL, type PaneView } from '../../model/index.js'
import { fitNames, fitRight, type FitRightState } from '../../motion/fit.js'
import type { FrameGate } from '../../motion/gate.js'
import { HeightBlock, MotionColumn, useFrameState, useMotion } from '../../motion/react.js'
import { aid, clsSel, cssVars, cx } from '../../styles/cls.js'
import { usePane } from './context.js'
import { DetectStrip } from './DetectStrip.js'
import { HeaderDocked, HeaderFull, Stats } from './Header.js'
import { NowCard } from './NowCard.js'
import { PlanTrack } from './PlanTrack.js'
import { SettingsGear } from './RepoSettings.js'
import { chatBounds, clampTo, fitColumns, keyTarget, planBounds, readSizes, rightBounds, snapChat, SPLIT, SPLIT_LABELS, splitLayout, splittersFor, writeSizes, type PanelSizes } from './split.js'
import { Splitter } from './Splitter.js'

export interface FullShellProps {
  view: PaneView
  /** Plan column content (`#r-left`). */
  left?: ReactNode
  /** Map or timeline area content (`#r-mapwrap`). */
  map?: ReactNode
  /** Inspector content (inside `#r-insp`, wrapped in `.insp-c`). */
  inspector?: ReactNode
  /** Mini chat content (inside `#r-chat`). */
  chat?: ReactNode
  /** The chat's collapse and focus state, for the right column's yield rules. */
  chatState?: FitRightState
  /** The chat fell to its bar for room (not the person's choice): the caller stores it. */
  onSqueeze?: (squeezed: boolean, clearForce: boolean) => void
  /** The chat splitter collapses (a drag under 120 px, Home, a step down from 120 px) or opens the chat as the person. */
  onChatMin?: (min: boolean) => void
  /** The plan-column drawer is open (860 to 1179 px). */
  drawer: boolean
  /** The pane's width (the right column has no yield rules under 860 px). */
  paneWidth: number
}

const NO_CHAT: FitRightState = { chatMin: false, chatForce: false, busy: false }
const MIN = 'aidlc-min'

/** The right column chat's interface state (mockup `state.chatMin`, `chatForce`, `squeezed`). */
export interface RightChatUi { chatMin: boolean; chatForce: boolean; squeezed: boolean }

/**
 * The right column chat's state, held by the pane (mockup `state.chatMin`/`chatForce`/`squeezed`), with the
 * `onSqueeze` the frame calls when fitRight squeezes the chat or the room comes back. `busy` (the field
 * has focus or a draft) is false while there is no chat field; the mini chat (A21) takes this state over
 * and adds its field and its collapse button. `chatState` and `onSqueeze` keep their identity while the
 * values do not change, so the memoised layout is not re-rendered by them. `onSqueeze` runs in the
 * frame's fit pass (a layout effect), so its change is drawn through the pane's update gate in the next
 * render, never as a second commit of the same frame. `gate` is the pane's (the hook runs in the pane,
 * outside its motion context); without one it takes the context's.
 */
export function useRightChat(initial: Partial<RightChatUi> = {}, gate?: FrameGate): { chat: RightChatUi; chatState: FitRightState; onSqueeze: (squeezed: boolean, clearForce: boolean) => void; onChatMin: (min: boolean) => void } {
  const ctx = useMotion()
  const [chat, setChat] = useFrameState<RightChatUi>(gate ?? ctx.gate, () => ({ chatMin: false, chatForce: false, squeezed: false, ...initial }))
  const chatState = useMemo<FitRightState>(() => ({ chatMin: chat.chatMin, chatForce: chat.chatForce, busy: false }), [chat.chatMin, chat.chatForce])
  const onSqueeze = useCallback((squeezed: boolean, clearForce: boolean) => {
    // the room came back: forget the person's override (mockup fitRight); a squeeze is never stored as the person's choice
    setChat(c => (c.squeezed === squeezed && !(clearForce && c.chatForce) ? c : { ...c, squeezed, chatForce: clearForce ? false : c.chatForce }))
  }, [setChat])
  // the chat splitter: the person's collapse, or opening it (a squeezed chat is forced open, as the chevron does)
  const onChatMin = useCallback((min: boolean) => {
    setChat(c => (min ? (c.chatMin ? c : { ...c, chatMin: true, chatForce: false }) : (!c.chatMin && !c.squeezed ? c : { ...c, chatMin: false, chatForce: c.squeezed ? true : c.chatForce })))
  }, [setChat])
  return { chat, chatState, onSqueeze, onChatMin }
}

export const FullShell = memo(function FullShell({ view, left, map, inspector, chat, chatState = NO_CHAT, onSqueeze, onChatMin, drawer, paneWidth }: FullShellProps) {
  const pane = usePane()
  const engine = useMotion()
  const right = useRef<HTMLElement | null>(null)
  const chatBox = useRef<HTMLDivElement | null>(null)
  const mainEl = useRef<HTMLDivElement | null>(null)
  const leftEl = useRef<HTMLElement | null>(null)
  const chatSplit = useRef<HTMLDivElement | null>(null)
  /* ------------------------------------------------------------ resizable panels (owner request 2026-11-15) */
  const layout = splitLayout(paneWidth)
  const show = splittersFor(layout)
  const uid = useId()
  const ids = { left: `${uid}left`, right: `${uid}right`, chat: `${uid}chat` }
  // the person's sizes: changes from the splitters are drawn in the pane's next render (one per frame)
  const [sizes, setSizes] = useFrameState<PanelSizes>(engine.gate, readSizes)
  const sizesNow = useRef(sizes)
  const put = (next: PanelSizes, save: boolean): void => { sizesNow.current = next; setSizes(next); if (save) writeSizes(next) }
  const cols = fitColumns(paneWidth, layout, sizes)
  const sized = layout !== 'stacked' && (sizes.plan !== null || sizes.right !== null)
  const mainStyle = sized ? cssVars(layout === 'wide' ? { lw: `${String(cols.plan)}px`, rw: `${String(cols.right)}px` } : { rw: `${String(cols.right)}px` }) : undefined
  /** What the inspector and the chat share, from the last fit (the chat splitter's range). */
  const roomRef = useRef(0)
  const chatDrag = useRef(false)
  const start = useRef({ plan: 0, right: 0, w: 0, chat: 0, room: 0, chatPref: null as number | null })
  const widthOf = (el: Element | null, fallback: number): number => { const w = el ? el.getBoundingClientRect().width : 0; return w > 0 ? Math.round(w) : fallback }
  const paneW = (): number => { const w = mainEl.current?.clientWidth ?? 0; return w > 0 ? w : paneWidth }
  const begin = (): void => {
    const st = start.current
    st.w = paneW()
    st.plan = layout === 'wide' ? widthOf(leftEl.current, cols.plan) : 0
    st.right = widthOf(right.current, cols.right)
  }
  const save = (): void => { writeSizes(sizesNow.current) }
  const planKey = (key: string, shift: boolean): boolean => {
    const w = paneW(), rw = widthOf(right.current, cols.right)
    const r = keyTarget(key, shift, widthOf(leftEl.current, cols.plan), planBounds(w, rw), 'ArrowRight')
    if (r === null) return false
    put({ ...sizesNow.current, plan: r === 'reset' ? null : r }, true)
    return true
  }
  const sideKey = (key: string, shift: boolean): boolean => {
    const w = paneW(), lw = layout === 'wide' ? widthOf(leftEl.current, cols.plan) : 0
    const r = keyTarget(key, shift, widthOf(right.current, cols.right), rightBounds(w, lw), 'ArrowLeft')
    if (r === null) return false
    put({ ...sizesNow.current, right: r === 'reset' ? null : r }, true)
    return true
  }
  const shownMin = (): boolean => chatState.chatMin || squeezedRef.current === true
  const chatHeight = (): number => (shownMin() ? SPLIT.chatBar : chatBox.current?.offsetHeight ?? SPLIT.chatBar)
  const chatRoom = (): number => {
    if (roomRef.current > 0) return roomRef.current
    const insp = right.current?.querySelector<HTMLElement>(clsSel('insp'))
    return (insp ? insp.offsetHeight : 0) + chatHeight()
  }
  /** A chat size from a drag or a key: the bar is the person's collapse; any other height opens the chat at that height. */
  const setChatSize = (h: number, keep: number | null, persist: boolean): void => {
    if (h <= SPLIT.chatBar) {
      // only squeezed by fitRight (not the person collapse): asking for the bar changes nothing, so a
      // squeeze is never saved as the person collapse (a press jitter, ArrowDown or Home on the bar)
      if (!chatState.chatMin && squeezedRef.current === true) return
      if (!onChatMin) return
      onChatMin(true)
      if (sizesNow.current.chat !== keep) put({ ...sizesNow.current, chat: keep }, persist)
      else if (persist) save()
      return
    }
    onChatMin?.(false)
    put({ ...sizesNow.current, chat: h }, persist)
  }
  const chatKey = (key: string, shift: boolean): boolean => {
    const r = keyTarget(key, shift, chatHeight(), chatBounds(chatRoom()), 'ArrowUp', true)
    if (r === null) return false
    if (r === 'reset') { onChatMin?.(false); put({ ...sizesNow.current, chat: null }, true) }
    else setChatSize(r, sizesNow.current.chat, true)
    return true
  }
  const split = {
    plan: {
      begin, end: save, onKey: planKey,
      drag: (dx: number) => { const st = start.current; put({ ...sizesNow.current, plan: clampTo(st.plan + dx, planBounds(st.w, st.right)) }, false) },
      reset: () => { put({ ...sizesNow.current, plan: null }, true) },
    },
    side: {
      begin, end: save, onKey: sideKey,
      drag: (dx: number) => { const st = start.current; put({ ...sizesNow.current, right: clampTo(st.right - dx, rightBounds(st.w, st.plan)) }, false) },
      reset: () => { put({ ...sizesNow.current, right: null }, true) },
    },
    chat: {
      begin: () => { const st = start.current; st.chat = chatHeight(); st.room = chatRoom(); st.chatPref = sizesNow.current.chat; chatDrag.current = true },
      drag: (dy: number) => { const st = start.current; setChatSize(snapChat(st.chat - dy, chatBounds(st.room).max), st.chatPref, false) },
      end: () => { chatDrag.current = false; save() },
      onKey: chatKey,
      reset: () => { onChatMin?.(false); put({ ...sizesNow.current, chat: null }, true) },
    },
  }
  // null until the first fit after a mount: that fit always reports, so a squeeze stored in the pane by an
  // earlier mount (full screen left, or under 560 px) is cleared when the room is back (mockup setSq
  // compares with the stored state.squeezed); onSqueeze keeps the same state when nothing changes
  const squeezedRef = useRef<boolean | null>(null)
  /*
   * The chat box is `min` (its 46 px bar) when the person collapsed it or fitRight squeezed it (mockup
   * updateChat: minNow = chatMin || squeezed). While its height closes, the body stays drawn and `min`
   * waits for the motion to land (mockup `__minPending`), so the box never shows an empty band and its
   * CSS min-height (200 px without `min`) never snaps it back up when the motion lands. While it opens,
   * `min` goes at once: the basis motion has already taken the box's height from the 46 px bar.
   * React draws the class on the first paint only; from then on this pass owns it.
   */
  const [minFirst] = useState(chatState.chatMin)
  const wantMin = useRef(chatState.chatMin)
  const minPending = useRef(false)
  const syncMin = useRef<() => void>(() => undefined)
  syncMin.current = () => {
    const box = chatBox.current
    if (!box) return
    const want = wantMin.current
    const it = engine.itemOf(box)
    const closing = want && !box.classList.contains(MIN) && it !== undefined && it.mode === 'basis' && it.tgt < it.cur - 1
    box.classList.toggle(MIN, want && !closing)
    minPending.current = closing
  }
  const landed = useCallback(() => { if (minPending.current) { minPending.current = false; syncMin.current() } }, [])
  // after every commit, and when the column resizes: the yield order of 3.2 (mockup fitRight, then updateChat).
  // The first fit after a mount (the pane's first paint, a snapshot after the loading screen, full screen
  // entered again, crossing 560 px) snaps: the chat's height and the Now card's cap are set at once and `min`
  // goes on in this same layout pass, before the first paint, as the mockup's synchronous fitRight draws a
  // chat that must start squeezed as its bar (requests/A21.md item 28). Later fits keep the motion.
  const fit = (): void => {
    const col = right.current
    if (!col) return
    // a height the person set may be under the box's CSS 200 px minimum (`usr` lowers it to the bar)
    const usr = paneWidth >= 860 && sizes.chat !== null
    chatBox.current?.classList.toggle('aidlc-usr', usr)
    // while the chat splitter drags, the height follows the pointer at once (no glide behind it)
    const plan = fitRight(col, paneWidth, usr ? { ...chatState, chatSize: sizes.chat } : chatState, engine, landed, squeezedRef.current === null || chatDrag.current)
    const squeezed = plan ? plan.squeezed : false
    const clearForce = plan ? plan.clearForce : false
    wantMin.current = chatState.chatMin || squeezed
    syncMin.current()
    roomRef.current = plan ? plan.room : 0
    const sp = chatSplit.current
    if (sp && plan) {
      sp.setAttribute('aria-valuenow', String(wantMin.current ? SPLIT.chatBar : plan.chatH))
      sp.setAttribute('aria-valuemin', String(SPLIT.chatBar))
      sp.setAttribute('aria-valuemax', String(chatBounds(plan.room).max))
    }
    if (squeezed !== squeezedRef.current || clearForce) { squeezedRef.current = squeezed; onSqueeze?.(squeezed, clearForce) }
  }
  const fitRef = useRef(fit)
  fitRef.current = fit
  useLayoutEffect(fit)
  useLayoutEffect(() => {
    const col = right.current
    const RO = (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!col || !RO) return
    const ro = new RO(() => { fitRef.current() })
    ro.observe(col)
    return () => { ro.disconnect() }
  }, [])
  const onDrawer = useCallback(() => { pane.setUi(u => ({ drawer: !u.drawer })) }, [pane])
  return (
    <div className={cx('fs', view.flags.kitDown && 'kitdown', view.flags.paused && 'is-paused')}>
      <header className={cx('fs-top')}>
        <div {...aid('r-head')} className={cx('hd')}><HeaderFull header={view.header} /></div>
        <div {...aid('r-track')} className={cx('trk')}><PlanTrack track={view.track} full /></div>
        <div className={cx('right')} {...aid('r-stats')}><Stats header={view.header} drawer={drawer} onDrawer={onDrawer} /><SettingsGear /></div>
      </header>
      <div ref={mainEl} className={cx('fs-main', drawer && 'drawer')} {...aid('r-main')} data-window-drag-exclude="" style={mainStyle}>
        <aside ref={leftEl} id={ids.left} className={cx('fs-left')} {...aid('r-left')} aria-label={view.header.column} data-window-drag-exclude="">{left}</aside>
        {/* the splitters sit in the Tab order of the screen (plan, map, details); absolute, outside the grid flow */}
        {show.plan ? <Splitter kind="plan" label={SPLIT_LABELS.plan} controls={ids.left} aria={{ now: cols.plan, ...planBounds(paneWidth, cols.right) }} {...split.plan} /> : null}
        <section className={cx('fs-mapwrap')} {...aid('r-mapwrap')} aria-label={SHELL.team}>{map}</section>
        {show.right ? <Splitter kind="side" label={SPLIT_LABELS.side} controls={ids.right} aria={{ now: cols.right, ...rightBounds(paneWidth, layout === 'wide' ? cols.plan : 0) }} {...split.side} /> : null}
        <MotionColumn engine={engine} as="aside" className={cx('fs-right')} {...aid('r-right')} id={ids.right} aria-label={SHELL.rightLabel} elRef={right} beforeSettle={fitNames}>
          <HeightBlock {...aid('r-det')}>{view.detect ? <div><DetectStrip detect={view.detect} /></div> : null}</HeightBlock>
          <div className={cx('fs-now')}>{view.now && <NowCard now={view.now} />}</div>
          <div className={cx('insp')} {...aid('r-insp')} data-window-drag-exclude=""><div className={cx('insp-c')}>{inspector}</div></div>
          {show.chat ? <Splitter kind="chat" label={SPLIT_LABELS.chat} controls={ids.chat} elRef={chatSplit} {...split.chat} /> : null}
          <div ref={chatBox} id={ids.chat} className={cx('mchat', minFirst && 'min')} {...aid('r-chat')} role="region" aria-label={SHELL.chatRegion} data-ah="flex">{chat}</div>
        </MotionColumn>
      </div>
    </div>
  )
})

/** Loading in full screen: one centred column (max 520 px) instead of an empty three-column frame (spec 9, r3). */
export const FullLoading = memo(function FullLoading({ view }: { view: PaneView }) {
  return (
    <div className={cx('empty fs-load')} data-window-drag-exclude="">
      <div className={cx('empty-in')}>
        <header className={cx('dk-head')} {...aid('r-head')} style={{ padding: 0 }}><HeaderDocked header={view.header} /></header>
        <div {...aid('r-track')} style={{ padding: '18px 0 4px' }}><PlanTrack track={view.track} full={false} /></div>
        <div className={cx('fs-now')} style={{ padding: '12px 0 0' }}>{view.now && <NowCard now={view.now} />}</div>
      </div>
    </div>
  )
})
