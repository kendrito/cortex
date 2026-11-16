/**
 * The AIDLC tab body (`sidebar.right.pane.tab`, MASTER-PLAN A.7 "Mount"): the pane bound to the Session
 * the tab is in, with no provider of its own. It pushes the Session's `aidlc` projection, title, running
 * state, model label and `conversationContinuation` into the Session's feed, hands the pane a source with
 * its own host flags (full screen from the dock strip, visible, reduced motion) and the real actions, and
 * feeds the mini chat (A21) from the Session's own standard hooks: one `LiveChatHost` per body, filled by
 * `LiveChatBridge` beside the pane and handed to the pane as `chat` (A21's wiring, `src/pane/chat`). The
 * conversation factory is never mounted and no input binding is taken (A.7 "Mini chat").
 *
 * In-app scripted scenarios (C.4): when the host config reports `devScenarios: true` and the page URL
 * carries `aidlcScenario`, the body loads the dev chunk (`lib/client.dev.js`, never part of the main
 * bundle) and mounts the pane on the scripted source instead. It publishes that scripted pane in
 * `client.scripted` for the tab chip and the header badge, so nothing reads the host while a scenario plays
 * (`scripted.ts`).
 *
 * Escape (FINAL-DESIGN 13, last step of the order; mockup `setMode('docked', 'strip')`): the pane sends
 * `LEAVE_FULLSCREEN_EVENT` on its root when Escape has nothing else to close in full screen. Both bodies
 * listen for it and leave full screen through the dock strip's own toggle, then put the focus on that toggle
 * (defects P6-5).
 *
 * A render error under either body never leaves a blank tab (defects H1-11): the pane, and the chat bridge
 * beside it, sit inside `PaneBoundary` (`Boundary.tsx`), which shows the load-failed card with Retry. Retry
 * mounts the pane again and, on the real body, reads the whole snapshot again (`feed.retry()`).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { LEAVE_FULLSCREEN_EVENT, Pane } from '../pane/components/shell/Pane.js'
import { LiveChatBridge, LiveChatHost, type LiveChatBridgeProps } from '../pane/chat/index.js'
import { createPaneActions } from './actions.js'
import { PaneBoundary } from './Boundary.js'
import type { ClientFace, DevPane, SessionSeatProps, TabInfo } from './face.js'
import { focusMainComposer } from './focus.js'
import { useHeldFeed, usePushLive, useReducedMotion } from './hooks.js'
import { BodySource } from './source.js'
import { CLIENT_CLASS } from './styles.js'
import { modelOf } from './tree.js'
import { pageSearch, wantsDevScenario } from './scripted.js'

const NO_TAB: TabInfo = { sidebar: { fullscreen: false }, tab: { visible: true } }
const NO_RUNNING = (): boolean => false
/** The scripted pane reads nothing from the host: Retry on its boundary only mounts it again. */
const NO_RETRY_READ = (): void => undefined

export { wantsDevScenario }

/**
 * The pane root's request to leave full screen (Escape with nothing else to close, FINAL-DESIGN 13). The
 * pane (A08a, `Pane.tsx`) owns the name and dispatches it on its root, like `HIDE_TIP_EVENT`; the body
 * listens in the capture phase, so the event needs no bubbling. Re-exported for the client tests.
 */
export { LEAVE_FULLSCREEN_EVENT }

/**
 * Under this window width the host shows the panel full screen by itself (ui-sidebar-right `RightbarSeat`,
 * `viewportWidth < 768`) and its toggle would close the panel; Escape then leaves nothing, as the mockup's
 * `setMode` does under 768 px.
 */
export const AUTO_FULLSCREEN_PX = 768

/** The dock strip's full-screen toggle of the panel that holds `el` (the host's `PanelChrome` button). */
function stripToggle(el: Element): HTMLElement | null {
  return el.closest('[data-sidebar-right-panel]')?.querySelector<HTMLElement>('[data-sidebar-right-mode]') ?? null
}

/**
 * Leave full screen for the tab that holds `el`, when it is in full screen by choice (not the narrow-window
 * full screen), and put the focus on the strip toggle (mockup: focus goes to `#fsBtn`). Returns whether it
 * left. When the host did not toggle (a floated tab, no target), the focus stays where it is: the panel is
 * still in full screen and the toggle behind a float is not where the person is working.
 */
export function leaveFullscreenFrom(el: HTMLElement, client: Pick<ClientFace, 'leaveFullscreen'>, fullscreen: boolean): boolean {
  if (!fullscreen) return false
  const win = el.ownerDocument.defaultView
  if (win !== null && win.innerWidth < AUTO_FULLSCREEN_PX) return false
  if (!client.leaveFullscreen(el)) return false
  stripToggle(el)?.focus({ preventScroll: true })
  return true
}

/** Listen on the body wrapper for the pane's leave-full-screen request; `fullscreenRef` holds the latest flag. */
function useLeaveFullscreen(wrapRef: { readonly current: HTMLDivElement | null }, client: ClientFace, fullscreenRef: { readonly current: boolean }): void {
  useEffect(() => {
    const el = wrapRef.current
    if (el === null) return undefined
    const on = (): void => { leaveFullscreenFrom(el, client, fullscreenRef.current) }
    el.addEventListener(LEAVE_FULLSCREEN_EVENT, on, true)
    return () => { el.removeEventListener(LEAVE_FULLSCREEN_EVENT, on, true) }
  }, [wrapRef, client, fullscreenRef])
}

export function AidlcBody(props: SessionSeatProps): ReactElement {
  const { client } = props
  const search = pageSearch()
  const [dev] = useState(() => wantsDevScenario(client, search))
  // keyed by Session: a new Session starts from no pane, so the disposed pane of the old one is never drawn
  // while the new chunk promise is pending (the strip already reads "Starting" for it)
  return dev ? <DevBody key={props.sessionId} {...props} search={search} /> : <RealBody {...props} />
}

function RealBody(props: SessionSeatProps): ReactElement {
  const { client, sessionId } = props
  const info = props.useTabInfo?.() ?? NO_TAB
  const feed = useHeldFeed(client.registry, sessionId)
  usePushLive(feed, props.useProjection)
  const running = props.useSession(s => s.running === true) ?? NO_RUNNING()
  const title = props.useSessions(s => s.byId[sessionId]?.displayTitle ?? '')
  const model = modelOf(props.useProjection('modelSelection'))
  const continuation = props.useProjection('conversationContinuation')
  useLayoutEffect(() => { feed.setMeta({ title, running, modelLabel: model }) }, [feed, title, running, model])
  useLayoutEffect(() => { feed.setContinuation(continuation) }, [feed, continuation])

  const reduced = useReducedMotion()
  const fullscreen = info.sidebar.fullscreen
  const visible = info.tab.visible
  const source = useMemo(() => new BodySource(feed, { fullscreen, visible, reducedMotion: reduced }), [feed]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { source.setHost({ fullscreen, visible, reducedMotion: reduced }) }, [source, fullscreen, visible, reduced])

  // the latest tab information for actions created once
  const infoRef = useRef(info)
  infoRef.current = info
  const wrapRef = useRef<HTMLDivElement>(null)
  const fullscreenRef = useRef(fullscreen)
  fullscreenRef.current = fullscreen
  useLeaveFullscreen(wrapRef, client, fullscreenRef)

  // the mini chat's door to the real conversation (A21): "Open in chat" leaves full screen for the main chat
  const chat = useMemo(() => new LiveChatHost({
    openInChat: () => {
      const el = wrapRef.current
      if (infoRef.current.sidebar.fullscreen) client.leaveFullscreen(el)
      const d = el?.ownerDocument
      if (d) focusMainComposer(d)
    },
  }), [client])
  useEffect(() => () => { chat.dispose() }, [chat])

  const actions = useMemo(() => createPaneActions({
    sessionId, fetch: client.fetch, feed,
    execute: line => client.execute(sessionId, line),
    openResource: address => {
      const own = infoRef.current.tab.actions?.openResource
      if (own) own(address, { preferNewPane: true })
      else client.openResource(address, { preferNewPane: true })
    },
    cwd: () => client.cwd(sessionId),
    isFullscreen: () => infoRef.current.sidebar.fullscreen,
    focusMiniChat: () => { chat.requestFocus() },
    focusMainComposer: () => { const d = wrapRef.current?.ownerDocument; if (d) focusMainComposer(d) },
    openSession: id => { client.openSession(id) },
  }), [chat, client, feed, sessionId])

  const bridge = bridgeProps(props, chat)
  // Retry on the boundary's card: the pane is mounted again and the whole body is read again
  const retryRead = useCallback(() => { feed.retry() }, [feed])

  return (
    <div ref={wrapRef} className={`${CLIENT_CLASS}__body`} data-aidlc-session={sessionId}>
      <PaneBoundary onRetry={retryRead}>
        {bridge !== null && <LiveChatBridge {...bridge} />}
        <Pane chat={chat} source={source} actions={actions} />
      </PaneBoundary>
    </div>
  )
}

/** The bridge's props when the composition has a conversation and an input (else the chat stays empty). */
function bridgeProps(props: SessionSeatProps, host: LiveChatHost): LiveChatBridgeProps | null {
  const { useConversation, useInput, inputActions } = props
  if (useConversation === undefined || useInput === undefined || inputActions === undefined || inputActions === null) return null
  return {
    host,
    useConversation: useConversation as unknown as LiveChatBridgeProps['useConversation'],
    useSession: props.useSession as unknown as LiveChatBridgeProps['useSession'],
    useInput: useInput as unknown as LiveChatBridgeProps['useInput'],
    inputActions: inputActions as LiveChatBridgeProps['inputActions'],
  }
}

/**
 * The scripted pane (dev only). Falls back to the real pane when the dev chunk cannot be loaded. The tab body
 * is not a landmark, so the pane names its own (`landmark`: role complementary, "AIDLC"), as the real pane does.
 * The scripted pane (source and first-load state, or `'failed'`) is published for the chip and badge while
 * the body is mounted. Mounted keyed by Session (`AidlcBody`), so a new Session starts from `{ pane: null }`.
 */
function DevBody(props: SessionSeatProps & { search: string }): ReactElement | null {
  const { client, search, sessionId } = props
  const info = props.useTabInfo?.() ?? NO_TAB
  const reduced = useReducedMotion()
  const [state, setState] = useState<{ pane: DevPane | null; failed: boolean }>({ pane: null, failed: false })
  const wrapRef = useRef<HTMLDivElement>(null)
  const host = { fullscreen: info.sidebar.fullscreen, visible: info.tab.visible, reducedMotion: reduced }
  const hostRef = useRef(host)
  hostRef.current = host
  const fullscreenRef = useRef(host.fullscreen)
  fullscreenRef.current = host.fullscreen
  useLeaveFullscreen(wrapRef, client, fullscreenRef)

  useEffect(() => {
    let alive = true
    let made: DevPane | null = null
    let withdraw: (() => void) | null = null
    const fail = (): void => {
      withdraw = client.scripted.put(sessionId, 'failed')
      setState({ pane: null, failed: true })
    }
    const load = client.loadDev
    if (load === null) { fail(); return () => { withdraw?.() } }
    load().then(mod => {
      if (!alive) return
      made = mod.createDevPane(search, hostRef.current, wrapRef.current?.ownerDocument.defaultView ?? window)
      withdraw = client.scripted.put(sessionId, made)
      setState({ pane: made, failed: false })
    }, (e: unknown) => {
      console.warn(`AIDLC: the scripted scenario could not be loaded: ${e instanceof Error ? e.message : String(e)}`)
      if (alive) fail()
    })
    return () => { alive = false; withdraw?.(); made?.dispose() }
  }, [client, search, sessionId])
  useLayoutEffect(() => { state.pane?.setHost(host) }, [state.pane, host.fullscreen, host.visible, host.reducedMotion]) // eslint-disable-line react-hooks/exhaustive-deps

  if (state.failed) return <RealBody {...props} />
  return (
    <div ref={wrapRef} className={`${CLIENT_CLASS}__body`} data-aidlc-session={props.sessionId} data-aidlc-dev="">
      {state.pane && (
        <PaneBoundary onRetry={NO_RETRY_READ}>
          <Pane source={state.pane.source} actions={state.pane.actions} dev={state.pane.dev} landmark />
        </PaneBoundary>
      )}
    </div>
  )
}
