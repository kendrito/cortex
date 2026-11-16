/**
 * The AIDLC marks outside the pane:
 * - the tab chip (`sidebar.right.pane.tab.title`, FINAL-DESIGN 5.1): "AIDLC", a state dot and a short
 *   suffix, from the same feed the pane reads;
 * - the header badge (`conversation.session.header.actions`, MASTER-PLAN A.7): a quiet "AIDLC" action that
 *   opens the pane and mirrors the chip's dot; no poll (the old 15 s poll is gone, FINAL-DESIGN 11 item 1);
 * - the session row dot (`sidebar.session.row.trailing`, B09 #6628): the run state of any listed Session
 *   whose `aidlc` projection the client holds (it reads the Session list only, never the host).
 *
 * While the page plays a scripted scenario (C.4) the chip and the badge read the scripted pane (source and
 * first-load state) the tab body publishes (`scripted.ts`) and open no real feed, so no `/api/aidlc` request leaves the page.
 */

import { memo, useLayoutEffect, type ReactElement } from 'react'
import { normalizeLive } from '../contract/index.js'
import { injectPaneStyles } from '../pane/styles/index.js'
import { cx } from '../pane/styles/cls.js'
import { engaged } from './auto-open.js'
import { chipFor, ROW_WORD, rowTone } from './chip.js'
import type { ClientFace, ScriptedPane, SessionSeatProps } from './face.js'
import { useFeedState, useHeldFeed, usePushLive } from './hooks.js'
import { CLIENT } from './strings.js'
import { useScriptedChip, useScriptedEntry, useScriptedMode } from './scripted.js'
import { CLIENT_CLASS, injectClientStyles } from './styles.js'
import type { ChipView } from '../pane/model/index.js'

/** The mockup's tab glyph (dashed ring around a dot). */
function TabGlyph(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="3" /><circle cx="12" cy="12" r="8.5" strokeDasharray="3 3" />
    </svg>
  )
}

function useSheets(): void {
  useLayoutEffect(() => {
    if (typeof document === 'undefined') return
    injectPaneStyles(document)
    injectClientStyles(document)
  }, [])
}

const Dot = memo(function Dot({ chip }: { chip: ChipView }) {
  return <i className={cx('tdot', chip.dot !== null && 'on', chip.dot)} aria-hidden="true" />
})

/**
 * The tab chip: glyph, "AIDLC", the state dot and the live suffix. While the page plays a scripted scenario
 * (C.4) it reads the scripted source the tab body publishes and never opens a real feed (no host read).
 */
export function AidlcTitle(props: SessionSeatProps): ReactElement {
  return useScriptedMode(props.client) ? <ScriptedTitle {...props} /> : <RealTitle {...props} />
}

/** The chip's markup (exported for the chip width suite, which nests it the way the dock kit does). */
export function TitleView({ chip }: { chip: ChipView }): ReactElement {
  return (
    <span className={`${CLIENT_CLASS}__title ${cx('chip')}`} aria-label={chip.aria} data-aidlc-chip="" data-dockkit-tab-fit="">
      <TabGlyph />
      <span>{CLIENT.tabTitle}</span>
      <Dot chip={chip} />
      <span className={cx('live')}>{chip.text}</span>
    </span>
  )
}

function RealTitle(props: SessionSeatProps): ReactElement {
  useSheets()
  const feed = useHeldFeed(props.client.registry, props.sessionId)
  usePushLive(feed, props.useProjection)
  const state = useFeedState(feed)
  return <TitleView chip={chipFor(state.snapshot, state.loadFailed)} />
}

function ScriptedTitle(props: SessionSeatProps): ReactElement {
  const entry = useScriptedEntry(props.client.scripted, props.sessionId)
  if (entry === 'failed') return <RealTitle {...props} />
  return <ScriptedTitleOn pane={entry ?? null} />
}

function ScriptedTitleOn({ pane }: { pane: ScriptedPane | null }): ReactElement {
  useSheets()
  return <TitleView chip={useScriptedChip(pane)} />
}

/** The header badge, shown once the Session is engaged. */
export function AidlcBadge(props: SessionSeatProps): ReactElement | null {
  const raw = props.useProjection('aidlc')
  if (raw === undefined || !engaged(normalizeLive(raw))) return null
  return <BadgeOn {...props} />
}

function BadgeOn(props: SessionSeatProps): ReactElement {
  return useScriptedMode(props.client) ? <ScriptedBadge {...props} /> : <RealBadge {...props} />
}

function BadgeView({ chip, client }: { chip: ChipView; client: ClientFace }): ReactElement {
  return (
    <button type="button" className={`${CLIENT_CLASS}__badge ${cx('chip')}`} title={CLIENT.badgeTitle} aria-label={CLIENT.badgeAria(chip.text)}
      data-testid="aidlc-badge" onClick={() => { client.openPane() }}>
      {CLIENT.tabTitle}
      <Dot chip={chip} />
    </button>
  )
}

function RealBadge(props: SessionSeatProps): ReactElement {
  useSheets()
  const feed = useHeldFeed(props.client.registry, props.sessionId)
  usePushLive(feed, props.useProjection)
  const state = useFeedState(feed)
  return <BadgeView chip={chipFor(state.snapshot, state.loadFailed)} client={props.client} />
}

/** The badge of a scripted scenario: the scripted chip (no real feed); the real one if the chunk failed. */
function ScriptedBadge(props: SessionSeatProps): ReactElement {
  const entry = useScriptedEntry(props.client.scripted, props.sessionId)
  if (entry === 'failed') return <RealBadge {...props} />
  return <ScriptedBadgeOn pane={entry ?? null} client={props.client} />
}

function ScriptedBadgeOn({ pane, client }: { pane: ScriptedPane | null; client: ClientFace }): ReactElement {
  useSheets()
  return <BadgeView chip={useScriptedChip(pane)} client={client} />
}

/** The list state the row dot reads: the projections the client holds, and each row's summary values. */
export interface RowListState {
  readonly projectionsBySession: Readonly<Record<string, { readonly values: Readonly<Record<string, unknown>> } | undefined>>
  readonly byId?: Readonly<Record<string, {
    readonly projectionValues?: Readonly<Record<string, unknown>>
    readonly running?: boolean
    readonly agentAvailable?: boolean
  } | undefined>>
}

export interface RowDotProps {
  readonly sessionId: string
  readonly useSessions: <T>(select: (s: RowListState) => T) => T
  readonly client: ClientFace
}

const stateIn = (v: unknown): string | null => {
  if (typeof v !== 'object' || v === null) return null
  const s = (v as { state?: unknown }).state
  return typeof s === 'string' ? s : null
}

/**
 * The run state of one listed Session (a primitive, so rows re-render only on a change): from the `aidlc`
 * value the client holds for an open Session, else from the row's summary values (`aidlcRun`, a summary
 * projection the host may publish so unopened Sessions show their dot too; requests/A20.md).
 *
 * A cold row (not opened since the restart: no live agent, so the row is neither running nor available) is
 * served from the projection cache with the state as stored. A stored `running` or `held` there is a run the
 * restart interrupted: nothing is working on it, so the row shows the paused dot until the Session is opened
 * and the host publishes the real state (MASTER-PLAN A.3 step 8; requests/A10.md item 45). A live row keeps
 * its own state.
 */
export function runStateOf(list: RowListState, sessionId: string): string | null {
  const live = list.projectionsBySession[sessionId]?.values.aidlc
  if (typeof live === 'object' && live !== null) return stateIn((live as { run?: unknown }).run)
  const row = list.byId?.[sessionId]
  const stored = stateIn(row?.projectionValues?.aidlcRun)
  const cold = row?.running !== true && row?.agentAvailable !== true
  return cold && (stored === 'running' || stored === 'held') ? 'paused' : stored
}

export function AidlcRowDot(props: RowDotProps): ReactElement | null {
  const state = props.useSessions(s => runStateOf(s, props.sessionId))
  const tone = rowTone(state)
  useSheets()
  if (tone === null || state === null) return null
  const word = ROW_WORD[state] ?? ''
  return (
    <span className={`${CLIENT_CLASS}__rowdot ${cx('chip')}`} role="img" aria-label={word} title={word} data-aidlc-run={state}>
      <i className={cx('tdot on', tone)} aria-hidden="true" />
    </span>
  )
}
