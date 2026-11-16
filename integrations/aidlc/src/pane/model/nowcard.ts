/**
 * The Now card view (FINAL-DESIGN 5.4), ported from the mockup's nowCard and renderNow over the
 * contract's NowCard. The host decides what the card says; the pane adds the state word, the
 * needs line that agrees with the card's actions, the fine print, the disabled states, the
 * approve-route fallback and the client-only loading cards.
 */

import type { AidlcSnapshot, NowCard } from '../../contract/index.js'
import { LOAD_LIMIT_MS, NOW, NOW_CARDS, STOPPED_NOW_KEY } from './copy.js'
import { fmtClock, pathSegments } from './format.js'
import type { NowActionView, NowView, PaneUi, Tone } from './types.js'

const DOT: Record<NowView['kind'], Tone> = { working: 'run', approval: 'wait', question: 'wait', held: 'wait', paused: 'idle', problem: 'bad', done: 'ok', loading: 'run' }
const LINK_IDS = new Set(['open-summary'])

export interface NowContext {
  ui: PaneUi
  kitDown: boolean
  phaseName: string                 // the current phase's full name (working state word)
  working: number                   // agents working (plain sentence when the host sent no card)
  /** The orchestrator is idle (its tree root neither running, provisioning nor waiting, the session not running). */
  orchIdle?: boolean
  /** The state word of the stopped campaign card (the Planning phase's name, mockup nowCard); default `phaseName`. */
  stoppedPhase?: string
}

/** The client-only cards while no snapshot has arrived (9.5). */
export function loadingNow(ui: PaneUi, now: number): NowView {
  const failed = ui.loadFailed || (ui.loadingSince != null && now - ui.loadingSince >= LOAD_LIMIT_MS)
  const base = {
    clampTitle: true, clampDetail: true, refs: [], link: null, command: null, fine: null, stats: [], note: null, disabled: false,
    time: fmtClock(now),
  }
  if (failed) {
    return {
      ...base, key: 'loadfail', kind: 'problem', dot: 'bad', state: NOW.stateWord.problem, title: NOW.loadFailedTitle, detail: NOW.loadFailedDetail,
      clampDetail: false, actions: [{ id: 'retry-kit', label: NOW.retry, primary: true, disabled: false, approval: null }],
      needs: { text: NOW.needs.loadFailed, needed: true },
    }
  }
  return {
    ...base, key: 'loading', kind: 'loading', dot: 'run', state: NOW.stateWord.loading, title: NOW.loadingTitle, detail: NOW.loadingDetail,
    actions: [], needs: { text: NOW.nothingNeeded, needed: false },
  }
}

/**
 * The card for a snapshot; a plain sentence when the host sent none (12.1 `now`). The plain
 * sentence says the run is working, so it is made only while the run is running (or no run is
 * known yet). With no agent working and the orchestrator idle the plain card says it waits for the
 * next round with the idle dot: the running dot is kept only while something works.
 * A stopped campaign whose run is not running but has not ended (paused, waiting, held) and has no
 * card gets the stopped card (5.4 "Now card always present"; live L7-aw1 after Stop campaign). A
 * finished, cancelled or failed run is not running the port, so it gets no stopped card; any other
 * finished, cancelled, failed, paused, held or waiting run without a card shows none.
 */
export function nowView(snapshot: AidlcSnapshot, ctx: NowContext): NowView | null {
  const runState = snapshot.run?.state ?? null
  const runWorking = runState === null || runState === 'running'
  const plain = !snapshot.now && runWorking && snapshot.session.active && snapshot.workspace.installed
  const plainIdle = plain && ctx.working === 0 && ctx.orchIdle === true
  // The stopped-card fallback says the port runs on as ordinary tasks: true while the run is paused,
  // waiting or held, false once it ended (finished, cancelled or failed), so those get no card.
  const runEnded = runState === 'finished' || runState === 'cancelled' || runState === 'failed'
  const stoppedCard = !snapshot.now && !plain && !!snapshot.detect?.stopped && !runEnded && snapshot.session.active && snapshot.workspace.installed
  const card: NowCard | null = snapshot.now ?? (plain ? {
    key: plainIdle ? 'w0-idle' : 'w0', kind: 'working', title: plainIdle ? NOW.plainIdle : NOW.plain(ctx.phaseName, ctx.working),
    detail: '', ask: null, at: snapshot.at, refs: [], actions: [], stats: [],
  } : stoppedCard ? NOW_CARDS.stopped({ at: snapshot.at, refactor: snapshot.detect?.kind === 'refactor' }) : null)
  if (!card) return null
  const ui = ctx.ui
  const kind = card.kind
  const approvalKind = kind === 'approval'
  const noRoute = approvalKind && !ui.approveRoute
  const approvalId = card.actions.find(a => a.approval)?.approval ?? null
  const approval = approvalId ? snapshot.approvals.find(a => a.id === approvalId) ?? null : snapshot.approvals[0] ?? null
  // Buttons: at most two, plus one text link. A click in flight disables every button of the card
  // (5.4: Resume, Continue, Raise the limit, Retry and the approval pair cannot be clicked twice);
  // a down kit disables approve (9.3).
  const buttons: NowActionView[] = []
  let link: NowView['link'] = null
  for (const a of card.actions) {
    if (noRoute && a.id === 'approve') continue
    if (!a.primary && LINK_IDS.has(a.id) && !link) { link = { id: a.id, label: a.label, path: null }; continue }
    if (buttons.length >= 2) continue
    const inFlight = ui.inFlight != null
    buttons.push({
      id: a.id, label: ui.inFlight === 'approve' && a.id === 'approve' ? NOW.approving : a.label, primary: a.primary,
      disabled: (ctx.kitDown && a.id === 'approve') || inFlight, approval: a.approval ?? null,
    })
  }
  if (approvalKind && !link && card.refs[0]) link = { id: 'open-ref', label: NOW.openDesign, path: card.refs[0].path }
  const hasPrimary = buttons.some(b => b.primary)
  // The needs line matches the kind (5.4 r1): "Nothing needed" only when the card has no primary action.
  let needsText: string | null = noRoute ? NOW.needs.approvalNoRoute : card.ask
  if (!needsText && hasPrimary) {
    const first = buttons.find(b => b.primary)!
    needsText = kind === 'approval' ? (approval?.kind === 'setup' ? NOW.needs.setup : NOW.needs.approval)
      : kind === 'question' ? NOW.needs.question : kind === 'held' ? NOW.needs.held : kind === 'paused' ? NOW.needs.paused
      : kind === 'problem' ? NOW.needs.problem : NOW.needs.generic(first.label)
  }
  const stateWord = kind === 'working' ? (card.key === STOPPED_NOW_KEY && snapshot.detect?.stopped ? ctx.stoppedPhase ?? ctx.phaseName : ctx.phaseName) : NOW.stateWord[kind]
  // The fine print says what an approve click records (5.4). A kit approval (a design approval of a
  // task, a checkpoint) is a human review under the git identity; the campaign's own design approval
  // (kind design, no task, no kit command) and the G-VAL waiver (checkpoint, node gval) are session run records.
  const hasApprove = card.actions.some(a => a.id === 'approve')
  const waiver = approval?.kind === 'checkpoint' && approval.node === 'gval'
  const campaignDesign = approval?.kind === 'design' && approval.task == null && !approval.command
  const fine = waiver && hasApprove && (approvalKind || approvalId != null) ? NOW.fineWaiver
    : !approvalKind || approval?.kind === 'setup' || approval?.kind === 'question' ? null
    : campaignDesign ? NOW.fineCampaign
    : noRoute ? NOW.fineNoRoute : NOW.fine
  // `busy`: a click is in flight (the note is being sent), so the note box disables its buttons.
  // The box belongs to the approval it was opened for (`ui.noteFor`): the next approval starts with its buttons.
  const noteHere = ui.noteOpen && (ui.noteFor == null || ui.noteFor === approval?.id)
  const note = approvalKind && noteHere ? { open: true, busy: ui.inFlight != null, ...NOW.note } : null
  return {
    key: card.key, kind, dot: plainIdle ? 'idle' : DOT[kind], state: stateWord, time: fmtClock(card.at),
    title: card.title,
    detail: noRoute ? `${card.detail} ${NOW.noRouteDetail}`.trim() : card.detail,
    clampTitle: kind !== 'question',
    clampDetail: !(kind === 'problem' || kind === 'held' || kind === 'approval'),
    refs: card.refs.slice(0, 3).map(r => ({ label: r.label, path: r.path, segments: pathSegments(r.path) })),
    actions: note ? [] : buttons,
    link: note ? null : link,
    command: noRoute && approval?.command ? { text: approval.command, copyLabel: NOW.copyLabel } : null,
    fine,
    stats: card.stats.map(s => ({ value: s.value, label: s.label })),
    needs: needsText ? { text: needsText, needed: true } : { text: NOW.nothingNeeded, needed: false },
    note,
    disabled: ctx.kitDown,
  }
}
