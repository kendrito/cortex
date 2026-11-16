/**
 * The AIDLC pane (FINAL-DESIGN 2-13, MASTER-PLAN A.7). One component tree for both layouts: it reads the
 * pane input from its `PaneSource`, keeps the pane-local interface state, derives the whole view with
 * the pure model (A03) and draws the screen the view names: a whole-pane state, loading, the docked
 * column (also full screen under 560 px), or the full-screen layout.
 *
 * Real time (FINAL-DESIGN 11, MASTER-PLAN D.1): it renders only from pushed data; the one 1 Hz clock runs
 * only while the view says something works and the tab is visible; the model's `wakeAt` is one timeout;
 * frames run only while a motion is in flight; a hidden tab draws nothing new until it returns.
 *
 * One commit per frame (D.1 "update coalescing"): source pushes, the clock, the wake timer, motion landings
 * and every interface change go through the engine's update gate (motion/gate.ts) and the frame-state
 * hooks (`useFrameState`, `useFrameRender`), so whatever changes within one animation frame is drawn by
 * one render. No state is set as a second commit from an effect: the announcer text is derived in render.
 *
 * Harness (requests/A04.md item 1): with `dev` present it reads the scripted clock, the initial UI state
 * and `approveRoute`, and hands its chat fixture (`dev.chat`) to the mini chat. Its own toast confirms the
 * person's actions.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent, type ReactElement } from 'react'
import type { ActionResult, NowActionId, PaneActions, PaneInput, PaneSource, SetupPlan } from '../../../contract/index.js'
import { EMPTY_SEATS, LOAD_LIMIT_MS, SHELL, TOAST, derive, type ModelMemo, type PaneUi, type PaneView } from '../../model/index.js'
import { SecondClock, armWake, browserTimerHost, type FrameHost } from '../../motion/clock.js'
import { MotionEngine } from '../../motion/engine.js'
import type { GateTrace } from '../../motion/gate.js'
import { updateFade } from '../../motion/fades.js'
import { fitNames } from '../../motion/fit.js'
import { MotionContext, useFrameRender, useFrameState } from '../../motion/react.js'
import { injectPaneStyles } from '../../styles/index.js'
import { PREFIX, aid, clsSel, cx, idSel } from '../../styles/cls.js'
import type { DevPaneProps } from '../../dev/props.js'
import { MiniChatContext, useMiniChat, type MiniChatHost } from '../../chat/index.js'
import { approvalFor, errorText, escapeStep, inFlightDone, isTextField, isWaiver, initialPaneUi, IN_FLIGHT_MS, NO_APPROVAL, openTarget, resumeToast, taskForNow, type NowActId } from './actions.js'
import { NoteDraftContext, PaneCommandsContext, type NoteDraft, type PaneCommands } from './context.js'
import { Docked } from './Docked.js'
import { HIDE_TIP_EVENT, LEAVE_FULLSCREEN_EVENT } from './events.js'
import { FullLoading, FullShell } from './FullShell.js'
import { REGIONS } from './regions.js'
import { RepoSettingsContext, RepoSettingsLayer, SettingsStateContext, useRepoSettings } from './RepoSettings.js'
import { setupProfileOf, type SettingsValues } from './settings.js'
import { StateScreen } from './StateScreen.js'
import { useInertSiblings } from './focus.js'
import { Toast, type ToastHandle } from './Toast.js'

// the pane's root events are declared once, in the leaf `events.ts` (the harness reads the same declaration)
export { HIDE_TIP_EVENT, LEAVE_FULLSCREEN_EVENT }
/** What the open settings layer covers: the screen (not the layer itself, the toast or the live regions). */
const UNDER_SETTINGS = (c: Element): boolean => {
  const id = c.getAttribute('data-aidlc-id')
  return id !== 'r-settings' && id !== 'toast' && id !== 'toast-live' && id !== 'live'
}
/**
 * The control focus returns to when the docked drill-in layer closes: the one that opens `key` (`data-open`;
 * a map node carries `data-sel`), never a copy that is folding out or leaving (R3-2). Covered content is
 * not passed over: the pass may run before the layer's cover lifts. Of several, the one in the Tab order
 * wins (a roving group's stop); else the first. A closed full-screen selection is not handled here: the
 * inspector returns that focus itself (A08c `full/Inspector.tsx`, with its pointer rule).
 */
function openerOf(root: HTMLElement, key: string): HTMLElement | null {
  let first: HTMLElement | null = null
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-open],[data-sel]'))) {
    if (el.getAttribute('data-open') !== key && el.getAttribute('data-sel') !== key) continue
    if (el.classList.contains(`${PREFIX}folding`) || el.classList.contains(`${PREFIX}leave`)) continue
    if (el.tabIndex >= 0) return el
    if (first === null) first = el
  }
  return first
}

/** ms without a first snapshot before the loading card turns into "The plan could not be read" (9.5): the model's one number. */
export const LOAD_FAIL_MS = LOAD_LIMIT_MS

export interface PaneProps extends DevPaneProps {
  /** Initial interface state (tests and probes: a pane width before the first measurement). */
  initialUi?: Partial<PaneUi>
  /** Frame host of the pane's motion and update gate (tests and probes; the browser's frames by default). Read once. */
  frames?: FrameHost
  /** The app's mini chat host (A20's LiveChatHost); the harness uses `dev.chat`. */
  chat?: MiniChatHost
  /**
   * The pane names its own landmark (`role="complementary"`, "AIDLC"; FINAL-DESIGN 13) also while `dev` is
   * passed: the app's scripted pane (A20 `DevBody`) sets it, because the tab body is not a landmark
   * (requests/A23.md item 6). The mockup harness leaves it unset (its host aside is the landmark there).
   * Without `dev` the pane is always its own landmark.
   */
  landmark?: boolean
}

const SCROLLERS = [clsSel('dk-scroll'), clsSel('layer-b'), clsSel('fs-left'), clsSel('insp'), `${clsSel('fs-right')}.aidlc-tight ${idSel('r-now')}`].join(',')

/* The OS reduced-motion setting, followed live: switching it on while the pane is idle flushes motion at once. */
interface ReducedQuery { matches: boolean; addEventListener?(t: 'change', fn: () => void): void; removeEventListener?(t: 'change', fn: () => void): void; addListener?(fn: () => void): void; removeListener?(fn: () => void): void }
let reducedList: ReducedQuery | null | undefined
function reducedQuery(): ReducedQuery | null {
  if (reducedList === undefined) {
    const mm = (globalThis as unknown as { matchMedia?: (q: string) => ReducedQuery }).matchMedia
    reducedList = typeof mm === 'function' ? mm.call(globalThis, '(prefers-reduced-motion: reduce)') : null
  }
  return reducedList
}
function subscribeReduced(fn: () => void): () => void {
  const q = reducedQuery()
  if (!q) return () => undefined
  if (q.addEventListener) { q.addEventListener('change', fn); return () => { q.removeEventListener?.('change', fn) } }
  q.addListener?.(fn)
  return () => { q.removeListener?.(fn) }
}
const prefersReduced = (): boolean => reducedQuery()?.matches ?? false
const noReduced = (): boolean => false
const docHiddenNow = (): boolean => (globalThis as unknown as { document?: { hidden?: boolean } }).document?.hidden === true

/**
 * The update gate's trace for the A09 burst probe (which commit of a frame came from which gate event):
 * only in the harness (`dev`) and only when the page defines `window.__aidlcGateTrace`, an array the
 * events are pushed to or a function that takes them. Off otherwise (the gate then checks one null).
 */
function devGateTrace(dev: unknown): GateTrace | null {
  if (dev === undefined || dev === null) return null
  const sink = (globalThis as { __aidlcGateTrace?: unknown }).__aidlcGateTrace
  if (Array.isArray(sink)) return e => { sink.push(e) }
  if (typeof sink === 'function') return sink as GateTrace
  return null
}

const isPlan = (r: ActionResult | SetupPlan): r is SetupPlan => (r as SetupPlan).kind !== undefined && (r as SetupPlan).files !== undefined

/**
 * The setup preview and consent with the choice held on the setup card (MASTER-PLAN A.8b, contract
 * `setup(preview, choice?)`). No choice: the one-argument call (the Default for new repos).
 */
function setupWith(actions: PaneActions, preview: boolean, choice: SettingsValues | null): Promise<ActionResult | SetupPlan> {
  return choice === null ? actions.setup(preview) : actions.setup(preview, choice)
}

export function Pane(props: PaneProps) {
  const { source, actions, dev } = props
  const landmark = dev === undefined || props.landmark === true
  // motion is off while reduced, hidden or drawing the return from a hidden tab (set below, read lazily)
  const motionOff = useRef(false)
  const framesHost = useRef(props.frames).current
  const engine = useMemo(() => new MotionEngine({ reduced: () => motionOff.current, frames: framesHost }), [framesHost])
  useEffect(() => () => { engine.dispose() }, [engine])
  const gate = engine.gate
  // every push of the source reaches the pane through the gate: pushes within one frame are one render.
  // The pane reads a GATED snapshot, taken by the gate's job right before React's listener runs, never the
  // live source: React re-reads the snapshot after each commit, and a live read would see a push that came
  // between the gated render and that check and force a synchronous second commit outside the gate (D.1)
  const gated = useRef<{ src: PaneSource; v: PaneInput } | null>(null)
  const getInput = useCallback((): PaneInput => {
    const g = gated.current
    if (g !== null && g.src === source) return g.v
    const v = source.get()
    gated.current = { src: source, v }
    return v
  }, [source])
  const subscribe = useCallback((fn: () => void) => {
    // one job per subscription (the gate keeps jobs by identity: many pushes in one frame are one job)
    const job = (): void => { gated.current = { src: source, v: source.get() }; fn() }
    // a push between the first render and this subscription had no listener: take it now (React compares
    // after subscribing and draws it once; only on mount or a new source)
    gated.current = { src: source, v: source.get() }
    return source.subscribe(() => { gate.request(job) })
  }, [source, gate])
  const input = useSyncExternalStore(subscribe, getInput, getInput)

  // product defaults, the scripted run's start (approve route, view, open lane, linger windows), then initialUi
  const [ui, setUiState] = useFrameState<PaneUi>(gate, () => initialPaneUi(dev, props.initialUi))
  // a new render with the same input and interface state: the clock moved (1 Hz tick, wake time, action result)
  const repaint = useFrameRender(gate)

  const rootRef = useRef<HTMLDivElement>(null)
  // the root carries `data-aidlc-moving` while layout motion runs (written when it starts and when the last
  // motion lands, never per frame), so a probe or a picture can wait for the settled layout
  useLayoutEffect(() => {
    engine.setActiveListener(on => { rootRef.current?.toggleAttribute('data-aidlc-moving', on) })
    return () => { engine.setActiveListener(null) }
  }, [engine])
  const toastRef = useRef<ToastHandle>(null)
  const memoRef = useRef<ModelMemo | null>(null)
  const inputRef = useRef<PaneInput>(input)
  const uiRef = useRef<PaneUi>(ui)
  const viewRef = useRef<PaneView | null>(null)
  const focusLane = useRef<string | null>(null)
  const focusBack = useRef<string | null>(null)
  const focusStop = useRef(false)
  const inFlight = useRef<{ waitRev: number | null; since: number } | null>(null)
  // the "Request changes" note as typed (kept across a refused send, a closed box and a view switch; emptied
  // when the host took it or the person cancelled)
  const noteDraft = useRef<NoteDraft>({ current: '' }).current
  // the text belongs to one approval of one session: another session or another first open approval starts
  // empty (a missing snapshot changes nothing: a reconnect must not empty the field)
  const noteFor = useRef<string | null>(null)
  if (input.snapshot) {
    const key = `${input.session.id}|${input.snapshot.approvals[0]?.id ?? ''}`
    if (noteFor.current !== null && noteFor.current !== key) noteDraft.current = ''
    noteFor.current = key
  }
  inputRef.current = input
  // uiRef.current is the interface state the model reads (`modelUi`, set below once the settings state is known)

  // the tab is hidden when the host says so or the document is (the host's flip may not reach a held
  // source at once, so the pane also follows the document itself; 11 item 8)
  const [docHidden, setDocHidden] = useFrameState(gate, docHiddenNow)
  const [retryNonce, setRetryNonce] = useFrameState(gate, 0)
  const subReduced = useCallback((fn: () => void) => subscribeReduced(() => { gate.request(fn) }), [gate])
  const osReduced = useSyncExternalStore(subReduced, prefersReduced, noReduced)
  const reduced = input.host.reducedMotion || osReduced
  const hidden = !input.host.visible || docHidden
  const hiddenRef = useRef(hidden)
  hiddenRef.current = hidden
  // the mini chat (A21): its host (the app's `chat`, else the harness fixture), the right column's yield
  // state and the narrow sheet's collapse, read through the update gate (requests/A21.md items 12 and 20)
  const mini = useMiniChat({ gate, sessionId: input.session.id, chat: props.chat, devChat: dev?.chat, visible: !hidden })
  // the first commit after the tab comes back is drawn as it is: one render on return, no catch-up
  // animation of what changed while hidden (FINAL-DESIGN 11 item 8, MASTER-PLAN D.1)
  const wasHidden = useRef(hidden)
  const returning = useRef(false)
  if (wasHidden.current && !hidden) returning.current = true
  wasHidden.current = hidden
  motionOff.current = reduced || hidden || returning.current

  // while hidden the latest toast waits and shows on return (nothing new is drawn in a hidden tab)
  const pendingToast = useRef<string | null>(null)
  const toast = useCallback((m: string) => {
    if (hiddenRef.current) { pendingToast.current = m; return }
    toastRef.current?.show(m)
  }, [])
  // a refusal of an action the person started with a click in this pane (requests/A20.md item 37): never
  // held back while hidden (a covered window on Windows reports document.hidden, and the click did arrive),
  // drawn at once then (no frame callback runs in a hidden document), and kept past the 3 s until the next
  // click in the pane or a change of the Now card or the open approvals (the effect below), so the person
  // can read what to do. Visible: drawn in the next frame as every toast (one render per frame, D.1)
  const failToast = useCallback((m: string) => {
    pendingToast.current = null
    toastRef.current?.show(TOAST.failed(m), { sticky: true, now: hiddenRef.current })
  }, [])
  // the per-repo settings layer (MASTER-PLAN A.8b): its state is drawn through the update gate
  const settings = useRepoSettings({ gate, actions, sessionId: input.session.id, toast })
  const settingsCtl = settings.ctl
  // the setup card's body names the profile a setup will use (requests/A03.md item 20): the choice held on the
  // card, else the "Default for new repos" the settings read answered; null until then (the snapshot's
  // profile). Taken from the settings state of this very render, so a "Change" to Balanced and the body line
  // are one commit (the settings state is frame state on the same gate); one stable object per value pair
  const setupProfile = setupProfileOf(settings.state)
  const modelUi = useMemo<PaneUi>(() => (ui.setupProfile === setupProfile ? ui : { ...ui, setupProfile }), [ui, setupProfile])
  uiRef.current = modelUi

  const clock = dev ? dev.clock : Date.now
  // a hidden tab draws nothing new (FINAL-DESIGN 11 item 8, MASTER-PLAN D.1): while hidden the pane keeps the
  // last drawn view and element tree, so pushes re-render nothing below the root; on return it derives once
  // from the live input (the `returning` commit, drawn as it is)
  const frozen = useRef<{ view: PaneView; memo: ModelMemo; tree: ReactElement } | null>(null)
  const held = hidden ? frozen.current : null
  // the harness's fast-forwarded steps (requests/A04.md item 14, dev only): when a new start's batch is in and
  // the pane draws the source's newest input, every step is derived in order first (memo carried, views
  // discarded), so the activity list keeps the lines only a skipped step proves; same render, no notification
  // or paint per step. The batch counts as done after its commit (an abandoned render folds it again)
  const replayed = useRef<number | null>(null)
  const replayNow = useRef<number | null>(null)
  // the wall time (requests/A03.md item 10): the harness's scripted clock is not real time, so the activity
  // throttle, the announcement merging and the handoff pulse window run on Date.now (the mockup's
  // performance.now, also while its run clock stands still); the model then puts those due times in
  // `view.wallWakeAt`. The product passes nothing (one clock: every due time is in `view.wakeAt`)
  const wallOpts = dev ? { wall: Date.now() } : undefined
  let base = memoRef.current
  replayNow.current = null
  const at = held === null ? clock() : 0
  if (held === null && dev?.replay) {
    const rp = dev.replay()
    if (rp.id !== replayed.current && input === source.get()) {
      for (const f of rp.frames) base = derive(f.input, modelUi, f.clock, base, { ...wallOpts, replay: true }).memo
      // the bench's slot table starts empty at the first paint after a fast-forward: the mockup's
      // fastForward renders nothing, so its boot render is the first to write c.bench (benchUnits, 8.3) and
      // picks fresh round-robin slots; slots carried through the skipped steps would differ (A09-p4)
      // the seat table starts empty too: the mockup never seats during fastForward (it draws nothing there)
      // and startScenario clears the seats, so its boot render gives every agent a seat once, in start
      // order; seats taken at skipped steps would leave gaps and another order (A09-p7). The same holds
      // for a map measured only after this render: nothing is seated without the box, so the first
      // measured render also seats in start order (the batch is never folded a second time)
      base = base === null ? base : { ...base, bench: [], seats: EMPTY_SEATS }
      replayNow.current = rp.id
    }
  }
  const { view, memo } = held ?? derive(input, modelUi, at, base, wallOpts)
  viewRef.current = view
  // the merged polite announcement (13): the model flushes at most one every 5 s; the region keeps the
  // last one (derived here, so it is part of the same commit, never a second one)
  const announcedRef = useRef('')
  if (view.announce) announcedRef.current = view.announce
  const announced = announcedRef.current

  /* ---------------------------------------------------------------- commands (stable) */

  // every interface change is drawn in the pane's next render (one per frame); `now` only for the first-paint measure
  const setUi = useCallback((patch: Partial<PaneUi> | ((u: PaneUi) => Partial<PaneUi>), now = false) => {
    setUiState(u => {
      const p = typeof patch === 'function' ? patch(u) : patch
      let changed = false
      for (const k of Object.keys(p) as (keyof PaneUi)[]) if (!Object.is(u[k], p[k])) { changed = true; break }
      return changed ? { ...u, ...p } : u
    }, now)
  }, [setUiState])
  const open = useCallback((target: string) => {
    const v = viewRef.current
    if (!v) return
    const r = openTarget(target, uiRef.current, v.lanesLayout)
    if (!r) return
    focusLane.current = r.focusLane
    setUi(r.patch)
  }, [setUi])

  // one action at a time: while one is in flight (until its snapshot or the 10 s limit, A.5 item 5) a second
  // click on any action button does nothing, so a double click never posts or toasts twice
  const busy = useCallback(() => uiRef.current.inFlight !== null || inFlight.current !== null, [])
  // `after.ok` runs with the ok answer (before its toast), `after.fail` after a refusal or a rejection
  const run = useCallback((id: NowActionId, call: () => Promise<ActionResult | SetupPlan>, okToast: string | null, after?: { ok?: () => void; fail?: () => void }) => {
    inFlight.current = { waitRev: null, since: Date.now() }
    setUi({ inFlight: id })
    const failed = (message: string): void => { inFlight.current = null; setUi({ inFlight: null }); failToast(message); after?.fail?.() }
    let p: Promise<ActionResult | SetupPlan>
    try { p = call() } catch (e: unknown) { p = Promise.reject(e) }
    p.then(res => {
      if (isPlan(res)) return
      if (res.ok) { after?.ok?.(); if (okToast) toast(okToast); if (inFlight.current) inFlight.current.waitRev = res.rev; repaint() }
      else failed(res.message)
    }, (e: unknown) => { failed(errorText(e)) })
  }, [setUi, toast, failToast, repaint])
  // an action outside the in-flight rule (retry the kit, set up, preview, stop the campaign): its refusal
  // and its rejection (a lost connection, a thrown call) are both shown, never swallowed
  const tell = useCallback(<T,>(call: () => Promise<T>, done: (r: T) => void) => {
    let p: Promise<T>
    try { p = call() } catch (e: unknown) { p = Promise.reject(e) }
    p.then(done, (e: unknown) => { failToast(errorText(e)) })
  }, [failToast])
  // the "Request changes" note field (focus returns to it when a send is refused)
  const focusNote = useCallback(() => { rootRef.current?.querySelector<HTMLElement>('[data-aidlc-id="nc-ta"]')?.focus({ preventScroll: true }) }, [])

  const act = useCallback((id: NowActId, extra?: { note?: string; approval?: string | null; path?: string | null; label?: string }) => {
    const snap = inputRef.current.snapshot
    switch (id) {
      case 'approve': {
        const a = approvalFor(snap, extra?.approval)
        if (busy()) return
        // the approval closed between the draw and the click (another window, a new step): say so, never nothing
        if (!a) { failToast(NO_APPROVAL); return }
        // the toast names what was approved: a design, a checkpoint, or the evidence of a G-VAL waiver
        run('approve', () => actions.approve(a), TOAST.approvedFor(a.kind, isWaiver(a)))
        return
      }
      // the box belongs to the approval it was opened for: another approval draws its own two buttons
      case 'request-changes': setUi({ noteOpen: true, noteFor: approvalFor(snap, extra?.approval)?.id ?? null }); return
      // while the note is on its way to the host the box is not the person's to close: the draft must still
      // be there when the send is refused (the buttons are off then; this holds the frame before they are)
      case 'cancelnote': if (busy()) return; noteDraft.current = ''; setUi({ noteOpen: false, noteFor: null }); return
      case 'sendnote': {
        // the note is kept until the host has taken it: the box closes only on an ok answer; a refusal (too
        // long, a closed approval, a lost connection) leaves it open with the text and focus in the field
        const note = (extra?.note ?? noteDraft.current).trim()
        if (note === '') { focusNote(); return }
        if (busy()) return
        const a = approvalFor(snap, extra?.approval)
        if (!a) { failToast(NO_APPROVAL); focusNote(); return }
        run('request-changes', () => actions.requestChanges(a, note), TOAST.sent, {
          ok: () => { noteDraft.current = ''; setUi({ noteOpen: false, noteFor: null }) },
          fail: () => { setUi({ noteOpen: true }); focusNote() },
        })
        return
      }
      case 'answer': actions.answerInChat(); return
      case 'show-task': { const t = taskForNow(snap); open(t != null ? `task:${String(t)}` : 'log'); return }
      case 'resume': if (!busy()) run('resume', () => actions.resumeRun(), resumeToast(extra?.label) === 'checking' ? TOAST.checking : TOAST.resumed); return
      case 'continue': if (!busy()) run('continue', () => actions.resumeRun({ continue: true }), TOAST.resumed); return
      case 'raise-limit': if (!busy()) run('raise-limit', () => actions.resumeRun({ raiseLimit: true }), TOAST.resumed); return
      case 'show-error': open('log'); return
      case 'retry-kit':
      case 'retryload':
        // mockup: 'retry' (kit card) toasts "Retrying the kit"; 'retryload' (the plan could not be read) shows
        // no toast. Without a snapshot only the load-failed card exists, so a 'retry-kit' there is a reload too.
        if (id === 'retry-kit' && snap) toast(TOAST.retrying)
        // a new nonce re-arms the 4 s timer even when the scripted clock gives the same loadingSince
        if (!snap) { setUi({ loadFailed: false, loadingSince: clock() }); setRetryNonce(n => n + 1) }
        tell(() => actions.retryKit(), r => { if (!r.ok) failToast(r.message) })
        return
      case 'show-kit': if (snap) toast(TOAST.kit(snap.kit.version, snap.kit.source)); return
      case 'setup': toast(TOAST.settingUp); tell(() => setupWith(actions, false, settingsCtl.choice()), r => { if (!isPlan(r) && !r.ok) failToast(r.message) }); return
      case 'preview': tell(() => setupWith(actions, true, settingsCtl.choice()), r => { if (isPlan(r)) toast(TOAST.preview(r)); else if (!r.ok) failToast(r.message) }); return
      // a failed "Turn on now" answers with its sentence (the client cannot draw in the pane): shown as the
      // failure toast; nothing, null or an empty answer is a success and shows nothing
      case 'turnon': tell(() => Promise.resolve(actions.turnOn()), r => { if (typeof r === 'string' && r !== '') failToast(r) }); return
      case 'open-summary': { const path = snap?.now?.refs[0]?.path; if (path) actions.openFile(path); else open('log'); return }
      case 'open-ref': if (extra?.path) actions.openFile(extra.path); return
      case 'copycmd': copyCommand(rootRef.current, snap?.approvals.find(a => a.command)?.command ?? '', toast); return
      case 'stopask': setUi({ stopAsk: true, whyOpen: false }); return
      case 'stopask2': focusStop.current = true; setUi({ stopAsk: true, whyOpen: false }); return
      case 'stopno': setUi({ stopAsk: false }); return
      case 'stopyes': setUi({ stopAsk: false }); tell(() => actions.stopCampaign(), r => { if (r.ok) toast(TOAST.stopped); else failToast(r.message) }); return
      case 'why': setUi(u => ({ whyOpen: !u.whyOpen })); return
    }
  }, [actions, clock, open, run, tell, busy, focusNote, setUi, setRetryNonce, toast, failToast, settingsCtl])

  const commands = useMemo<PaneCommands>(() => ({
    actions, setUi, open, act, toast,
    input: () => inputRef.current, ui: () => uiRef.current, now: clock,
  }), [actions, setUi, open, act, toast, clock])

  const onLayerBack = useCallback(() => {
    focusBack.current = `back:${uiRef.current.layer ?? ''}`
    setUi({ layer: null })
  }, [setUi])

  /* ---------------------------------------------------------------- effects */

  useLayoutEffect(() => { const d = rootRef.current?.ownerDocument; if (d) injectPaneStyles(d) }, [])

  // the burst probe's gate trace (harness only, off unless the page asks for it)
  useLayoutEffect(() => {
    const tr = devGateTrace(dev)
    if (tr === null) return
    gate.setTrace(tr)
    return () => { gate.setTrace(null) }
  }, [gate, dev])

  // the document's own visibility (a hidden tab draws nothing new until it returns)
  useLayoutEffect(() => {
    const d = rootRef.current?.ownerDocument
    if (!d) return
    // drawn as it is, outside the frame rule: leaving freezes the drawing before more pushes land, and the
    // return is the one render on return (what waited in the gate is drawn by it: flushNow runs the waiting
    // source job, which takes the newest snapshot)
    const on = (): void => { setDocHidden(d.hidden === true, true); if (!d.hidden) gate.flushNow() }
    on()
    d.addEventListener('visibilitychange', on)
    return () => { d.removeEventListener('visibilitychange', on) }
  }, [setDocHidden, gate])

  // a refusal toast stays until the person clicks again in the pane or the card it refused changes: a new
  // Now card or another set of open approvals (requests/A20.md item 37; at least the toast time either way)
  const snapNow = input.snapshot
  const refusalKey = snapNow ? `${snapNow.now?.key ?? ''}|${snapNow.approvals.map(a => a.id).join(',')}` : ''
  const refusalKeyWas = useRef(refusalKey)
  useEffect(() => {
    if (refusalKeyWas.current === refusalKey) return
    refusalKeyWas.current = refusalKey
    toastRef.current?.release()
  }, [refusalKey])
  const onClickCapture = useCallback(() => { toastRef.current?.release() }, [])

  // after every commit: keep the model's memory, arm motion after the first paint, fit and fade passes, focus requests
  // (a hidden commit drew nothing: no memo, measuring, fades or focus until the tab returns)
  useLayoutEffect(() => {
    // this frame has its commit: anything else that changes waits for the next frame (one render per frame);
    // the gate also stamps the end of this commit task (the passes below may run past a frame time)
    gate.committed()
    // a folded replay batch is done once its render is committed (its memo is kept below, also by a pane
    // that mounts hidden)
    if (replayNow.current !== null) { replayed.current = replayNow.current; replayNow.current = null }
    if (hidden) {
      // a pane that mounts hidden keeps its first drawing as the one it holds
      if (frozen.current === null) { memoRef.current = memo; frozen.current = { view, memo, tree } }
      return
    }
    memoRef.current = memo
    frozen.current = { view, memo, tree }
    // the return commit has been drawn: motion is live again from the next change on
    if (returning.current) {
      returning.current = false
      motionOff.current = reduced
      toastRef.current?.hold(false)
      const t = pendingToast.current
      pendingToast.current = null
      if (t !== null) toastRef.current?.show(t)
    }
    const root = rootRef.current
    if (!root) return
    engine.arm()
    fitNames(root)
    root.querySelectorAll<HTMLElement>(SCROLLERS).forEach(el => { updateFade(el) })
    if (focusLane.current) {
      const h = root.querySelector<HTMLElement>(`[data-lane="${focusLane.current}"]`)
      if (h) { h.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); h.focus({ preventScroll: true }) }
      focusLane.current = null
    }
    if (focusBack.current?.startsWith('back:') && !uiRef.current.layer) {
      const back = focusBack.current.slice(5)
      const t = (back === 'orch' ? null : openerOf(root, back)) ?? root.querySelector<HTMLElement>(idSel('lane-orch'))
      t?.focus({ preventScroll: true })
      focusBack.current = null
    }
    if (focusStop.current) {
      const d = root.querySelector<HTMLElement>(idSel('r-det'))
      d?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      d?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
      focusStop.current = false
    }
  })

  // scroll fades follow the scroll (one capture listener on the root)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const on = (e: Event): void => { const t = e.target as HTMLElement | null; if (t && t.matches?.(SCROLLERS)) updateFade(t) }
    root.addEventListener('scroll', on, true)
    return () => { root.removeEventListener('scroll', on, true) }
  }, [])

  // the pane's own width drives the container-query layouts the model also needs (paneWidth)
  useLayoutEffect(() => {
    const root = rootRef.current
    const RO = (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!root) return
    const measure = (now: boolean): void => { const w = Math.round(root.clientWidth); if (w > 0) setUi({ paneWidth: w }, now) }
    // the first measure corrects the first paint (before it is shown); resizes are drawn in the next frame's render
    measure(true)
    if (!RO) return
    const ro = new RO(() => { measure(false) })
    ro.observe(root)
    return () => { ro.disconnect() }
  }, [setUi])
  // full screen on and off (requests/A04.md item 25, A09-p5 chatsync check 1): the host's container has its new
  // width when the mode flips, but the ResizeObserver's measure is drawn a frame later, so the first render of
  // the new mode would take the old width (full screen with the docked width is the narrow layout: the mini
  // chat drawn as its 46 px sheet bar for one frame). Measured again here, before the paint, as the mount's
  // first measure is: no frame is ever drawn in one mode with the other mode's width. Not on mount (the
  // effect above measured) and only when the width differs (no render otherwise)
  const fullNow = input.host.fullscreen
  const fullSeen = useRef(fullNow)
  useLayoutEffect(() => {
    if (fullSeen.current === fullNow) return
    fullSeen.current = fullNow
    const root = rootRef.current
    if (!root) return
    const w = Math.round(root.clientWidth)
    if (w > 0 && w !== uiRef.current.paneWidth) setUi({ paneWidth: w }, true)
  }, [fullNow, setUi])

  // the one 1 Hz clock: only while something works and the tab is visible
  const clockOn = view.flags.clock && !hidden
  useEffect(() => {
    if (!clockOn) return
    const c = new SecondClock(browserTimerHost, () => { repaint() })
    c.set(true)
    return () => { c.dispose() }
  }, [clockOn, repaint])

  // the model's next due time (activity throttle, folds, re-seats, announcements): one timeout at the exact
  // delay (armWake). A fire draws only when the due time has come (`wakeAt - clock() <= 0`), through the gate
  // (if the frame already has a render, a push, that render covers it). A fire that finds it still ahead
  // never draws (D.1: no frame callbacks while idle): on real time (a timeout that fired a little early) it is
  // re-armed at max(20, left); on the harness's simulated clock it is re-armed only when the clock moved since
  // the arm, and a frozen clock (a finished, paused or held run, a kit) stops the timer altogether (D.1: no
  // 1 Hz timer in a finished run; A09-p4: 4 frame callbacks in 3 s in "finished", mockup 0). The harness clock
  // only moves again with a source push (step, resume, approve), so in the harness the input is a re-arm key
  // (`wakeKey`); the product (no dev) keeps the plain deps. A due time that has fired and is due is never
  // re-armed (no polling if the model kept it).
  const wakeAt = view.wakeAt
  const firedFor = useRef<number | null>(null)
  const simulated = dev !== undefined
  const wakeKey = simulated ? input : null
  useEffect(() => {
    if (wakeAt == null || hidden) return
    if (firedFor.current === wakeAt && wakeAt - clock() <= 0) return
    return armWake(browserTimerHost, wakeAt, clock, simulated, () => { firedFor.current = wakeAt; repaint() })
  }, [wakeAt, hidden, clock, simulated, repaint, wakeKey])
  // the harness's wall-time due time (activity throttle, announcements, pulse window; requests/A03.md item 10):
  // one real-time timeout at max(20, wallWakeAt - Date.now()), drawn through the gate; an early fire re-arms
  // without drawing, and a due time that has fired is never re-armed (the model drops it once passed).
  // Always null in the product
  const wallWakeAt = view.wallWakeAt
  const wallFiredFor = useRef<number | null>(null)
  useEffect(() => {
    if (wallWakeAt == null || hidden || wallFiredFor.current === wallWakeAt) return
    return armWake(browserTimerHost, wallWakeAt, browserTimerHost.now, false, () => { wallFiredFor.current = wallWakeAt; repaint() })
  }, [wallWakeAt, hidden, repaint])

  // loading: after 4 s without a snapshot the card turns into the problem card (9.5)
  const noSnap = input.snapshot === null
  useEffect(() => {
    if (!noSnap) { setUi({ loadingSince: null, loadFailed: false }); return }
    if (uiRef.current.loadFailed) return
    setUi(u => (u.loadingSince == null ? { loadingSince: clock() } : {}))
    const h = setTimeout(() => { setUi({ loadFailed: true }) }, LOAD_FAIL_MS)
    return () => { clearTimeout(h) }
  }, [noSnap, ui.loadingSince, retryNonce, setUi, clock])

  // an action stays disabled until a snapshot at or past its rev arrives, or 10 s pass (A.5 item 5)
  const snapRev = input.snapshot?.rev ?? null
  useEffect(() => {
    const f = inFlight.current
    if (!f || ui.inFlight === null) return
    const st = inFlightDone(f.waitRev, snapRev, f.since, Date.now())
    if (st === 'waiting') {
      const h = setTimeout(() => { repaint() }, Math.max(20, IN_FLIGHT_MS - (Date.now() - f.since)))
      return () => { clearTimeout(h) }
    }
    inFlight.current = null
    setUi({ inFlight: null })
    if (st === 'timeout') toast(TOAST.notConfirmed)
    return undefined
  })

  // full screen on and off: the layer and the drawer close (mockup setMode)
  const full = input.host.fullscreen
  const firstFull = useRef(true)
  useEffect(() => {
    if (firstFull.current) { firstFull.current = false; return }
    setUi({ layer: null, drawer: false, noteOpen: false, noteFor: null })
    engine.flush()
  }, [full, setUi, engine])

  // a hidden tab: nothing animates, nothing waits to land, the toast holds; reduced motion lands everything at once
  useEffect(() => { if (hidden || reduced) engine.flush() }, [hidden, reduced, engine])
  useEffect(() => { if (hidden) toastRef.current?.hold(true) }, [hidden])

  // the harness's initial selection, once the first snapshot is in (mockup boot: open(sel))
  const selDone = useRef(false)
  useEffect(() => {
    if (selDone.current || noSnap) return
    selDone.current = true
    if (dev?.ui.sel) open(dev.ui.sel)
  }, [noSnap, dev, open])

  // the harness's layer on load (`layer=settings`, `scn=settings`; requests/A04.md item 21): the per-repo
  // settings layer opens once, after the first paint with a snapshot, as a click on the header gear would (on
  // the not-set-up screen: as the setup card's "Change" would). Focus returns to that control on close. The
  // product (no dev) never reads it
  const devLayer = dev?.ui.layer ?? null
  const layerDone = useRef(false)
  const screenNow = view.screen
  useEffect(() => {
    if (layerDone.current || devLayer !== 'settings' || noSnap || screenNow === 'loading' || !settingsCtl.available) return
    layerDone.current = true
    const setup = screenNow === 'notSetUp'
    const opener = rootRef.current?.querySelector<HTMLElement>(setup ? '[data-act="settings-change"]' : '[data-act="settings"]') ?? null
    settingsCtl.open(setup ? 'setup' : 'header', opener)
  }, [devLayer, noSnap, screenNow, settingsCtl])

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    const root = rootRef.current
    const tipOpen = !!root?.querySelector(`${clsSel('tip')}.aidlc-on`)
    const s = escapeStep(uiRef.current, tipOpen, { full, inField: isTextField(e.target as Element | null) })
    if (s.step === 'tooltip') { e.preventDefault(); root?.dispatchEvent(new CustomEvent(HIDE_TIP_EVENT)); return }
    // the settings layer closes before the pane's own layer and selection (its own Escape runs first when focus is in it)
    const st = settingsCtl.state
    if (st.open) { e.preventDefault(); if (st.step === 'confirm') settingsCtl.back(); else settingsCtl.close(); return }
    if (s.step === 'none') return
    e.preventDefault()
    if (s.step === 'layer') { onLayerBack(); return }
    if (s.step === 'fullscreen') { root?.dispatchEvent(new CustomEvent(LEAVE_FULLSCREEN_EVENT)); return }
    setUi(s.patch)
  }, [onLayerBack, setUi, settingsCtl, full])

  // the open settings layer is modal (P6-4): docked it covers the whole pane, from 640 px it is a sheet over
  // the right column; either way the screen under it leaves the Tab order and the accessibility tree
  useInertSiblings(rootRef, settings.state.open, UNDER_SETTINGS)

  /* ---------------------------------------------------------------- render */

  // the full-screen layout reads only these two fields of the interface state (one stable object per value pair)
  const fullUi = useMemo(() => ({ drawer: ui.drawer, paneWidth: ui.paneWidth }), [ui.drawer, ui.paneWidth])

  // hidden: the very element tree of the last drawn commit, so React bails out below the root
  if (held) return held.tree

  const { Full, MiniChat, LayerBody } = REGIONS
  const selection = view.inspector.selection
  let screen
  if (view.screen === 'off' || view.screen === 'notSetUp') screen = view.stateScreen ? <StateScreen view={view.stateScreen} track={view.track} /> : null
  else if (view.screen === 'loading' && view.mode === 'full' && !view.lanesLayout) screen = <FullLoading view={view} />
  else if (view.lanesLayout) screen = <Docked view={view} onLayerBack={onLayerBack} chatMin={mini.sheetMin} />
  else if (Full) screen = <Full view={view} ui={fullUi} regions={REGIONS} chatState={mini.chatState} onSqueeze={mini.onSqueeze} onChatMin={mini.onChatMin} />
  else screen = <FullShell view={view} drawer={ui.drawer} paneWidth={ui.paneWidth} chatState={mini.chatState} onSqueeze={mini.onSqueeze} onChatMin={mini.onChatMin} chat={MiniChat ? <MiniChat view={view} sheet={false} /> : null} inspector={selection && LayerBody ? <LayerBody view={view} selection={selection} inspector /> : null} />

  const tree = (
    <MotionContext.Provider value={engine}>
      <PaneCommandsContext.Provider value={commands}>
      <NoteDraftContext.Provider value={noteDraft}>
        <MiniChatContext.Provider value={mini.context}>
          <RepoSettingsContext.Provider value={settingsCtl}>
          <SettingsStateContext.Provider value={settings.state}>
          {/* the landmark is the host's aside in the mockup harness; in the app (also its scripted pane) the pane names its own (FINAL-DESIGN 13) */}
          <div ref={rootRef} className={cx('root')} data-reduced={reduced ? '' : undefined} data-screen={view.screen} data-layout={view.layout} role={landmark ? 'complementary' : undefined} aria-label={landmark ? SHELL.paneLabel : undefined} onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
            {screen}
            {settingsCtl.available && <RepoSettingsLayer ctl={settingsCtl} state={settings.state} />}
            <Toast ref={toastRef} />
            <div className={cx('sr')} {...aid('live')} aria-live="polite">{announced}</div>
          </div>
          </SettingsStateContext.Provider>
          </RepoSettingsContext.Provider>
        </MiniChatContext.Provider>
      </NoteDraftContext.Provider>
      </PaneCommandsContext.Provider>
    </MotionContext.Provider>
  )
  return tree
}

/** Copy the approval command (mockup copycmd): the clipboard when allowed, else the text is selected. */
function copyCommand(root: HTMLElement | null, cmd: string, toast: (m: string) => void): void {
  const select = (): void => {
    const c = root?.querySelector(`${clsSel('nc-copy')} code`)
    const sel = root?.ownerDocument.getSelection()
    if (!c || !sel) return
    const range = root!.ownerDocument.createRange()
    range.selectNodeContents(c); sel.removeAllRanges(); sel.addRange(range)
    toast(TOAST.selected)
  }
  const nav = (globalThis as unknown as { navigator?: { clipboard?: { writeText(t: string): Promise<void> } } }).navigator
  try {
    if (!nav?.clipboard) { select(); return }
    nav.clipboard.writeText(cmd).then(() => { toast(TOAST.copied) }, select)
  } catch { select() }
}
