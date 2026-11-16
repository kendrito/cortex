/**
 * Pure decisions behind the pane's clicks and keys (mockup `open()`, the click handler's `data-act`
 * branches and the Escape order of FINAL-DESIGN 13). The Pane runs them; tests call them directly.
 */

import type { AidlcSnapshot, NowActionId } from '../../../contract/index.js'
import { DEFAULT_UI, NO_APPROVAL, type PaneUi } from '../../model/index.js'
import type { DevPaneProps } from '../../dev/props.js'

/**
 * The pane's first interface state: the product defaults, then what a scripted run asks for (`dev`: the
 * approve route, the URL's view and open lane, and the linger windows of the model's fold, requests/A04.md
 * item 10: the harness passes non-finite windows, so the SOURCE folds as the mockup does), then
 * `initialUi` (tests and probes) over everything.
 */
export function initialPaneUi(dev: DevPaneProps['dev'], initial?: Partial<PaneUi>): PaneUi {
  return {
    ...DEFAULT_UI,
    approveRoute: dev?.approveRoute ?? true,
    view: dev?.ui.view ?? DEFAULT_UI.view,
    open: dev?.ui.open ?? null,
    lingerMs: dev?.linger?.doneMs ?? DEFAULT_UI.lingerMs,
    failedLingerMs: dev?.linger?.failedMs ?? DEFAULT_UI.failedLingerMs,
    ...initial,
  }
}

/**
 * The longest "Request changes" note the host takes (`NOTE_MAX` in src/host/loop/actions.ts; the pane cannot
 * import host code, test/pane-shell/actions.spec.ts holds the two equal). The note field stops there.
 */
export const NOTE_MAX = 2000

/** An approve click or a note sent when no approval is open any more (the words are in the model's copy.ts). */
export { NO_APPROVAL }

/** A G-VAL waiver ("Accept the evidence"): a checkpoint approval of node `gval`; it approves no design. */
export function isWaiver(a: { id: string; node: string | null }): boolean {
  return a.node === 'gval' || a.id.startsWith('gval-waiver')
}

/**
 * Which toast confirms a click on a `resume` action: the host labels the same action "Resume" on a paused
 * run and "Check again" (or "Retry") on a card that asks for another look, which resumes nothing.
 */
export function resumeToast(label: string | undefined): 'resumed' | 'checking' {
  return label === undefined || /^resume\b/iu.test(label.trim()) ? 'resumed' : 'checking'
}

/** The message of a rejected action promise, in plain words. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** Everything a Now card, the detection strip, the facts or a state screen can ask for. */
export type NowActId = NowActionId | 'open-ref' | 'sendnote' | 'cancelnote' | 'copycmd' | 'stopask' | 'stopask2' | 'stopyes' | 'stopno' | 'why' | 'turnon' | 'preview' | 'retryload'

/** The mockup's `data-act` name for each action (the probes click these, requests/A04.md item 2). */
export const DATA_ACT: Readonly<Record<NowActId, string>> = {
  'approve': 'approve', 'request-changes': 'changes', 'answer': 'answer', 'show-task': 'showmissing', 'resume': 'resume',
  'continue': 'continue', 'raise-limit': 'raiselimit', 'show-error': 'showerr', 'retry-kit': 'retry', 'show-kit': 'kitinfo',
  'setup': 'setup', 'open-summary': 'summary', 'open-ref': 'opendesign', 'sendnote': 'sendnote', 'cancelnote': 'cancelnote',
  'copycmd': 'copycmd', 'stopask': 'stopask', 'stopask2': 'stopask2', 'stopyes': 'stopyes', 'stopno': 'stopno', 'why': 'why',
  'turnon': 'turnon', 'preview': 'preview', 'retryload': 'retryload',
}

/**
 * The pane action behind a Now card button. The model's "The plan could not be read" card (key `loadfail`)
 * carries the contract id `retry-kit` (the contract has no load-retry id); the mockup's button there is
 * `retryload`: it re-reads the plan and shows no "Retrying the kit" toast (mockup click handler).
 */
export function cardAct(cardKey: string, id: NowActionId): NowActId {
  return cardKey === 'loadfail' && id === 'retry-kit' ? 'retryload' : id
}

export interface OpenResult {
  patch: Partial<PaneUi>
  /** Docked: the lane header to scroll to and focus ("t:41", "m:poly"). */
  focusLane: string | null
}

/**
 * mockup `open(target)`: docked (and full screen under 560 px) a task or module expands its lane in place
 * and the rest opens as a layer; full screen selects it in the inspector. A group opens nothing docked.
 */
export function openTarget(target: string, ui: PaneUi, lanesLayout: boolean): OpenResult | null {
  let [kind, id] = splitTarget(target)
  let t = target
  if (kind === 'modlist') {
    t = `mod:${id}`
    if (lanesLayout) return { patch: { layer: t }, focusLane: null }
    kind = 'mod'
  }
  if (lanesLayout) {
    if (kind === 'task' || kind === 'mod') {
      const key = (kind === 'task' ? 't:' : 'm:') + id
      return { patch: { layer: null, open: key }, focusLane: key }
    }
    if (kind === 'group') return null
    return { patch: { layer: t }, focusLane: null }
  }
  const patch: Partial<PaneUi> = { sel: t }
  if (kind === 'unit' && /^\d+$/u.test(id)) patch.waferFocus = Number(id)
  return { patch, focusLane: null }
}

function splitTarget(t: string): [string, string] {
  const i = t.indexOf(':')
  return i < 0 ? [t, ''] : [t.slice(0, i), t.slice(i + 1)]
}

/**
 * The task behind "Show what is missing" (contract NowCard actions carry no task id): a reference to a
 * task file, else the task the card names ("Held open: Task 43 has no review record"), else the open
 * approval's task, else the first task held for a person, else the first task with a blocking finding.
 * Only tasks that exist count. Null when there is none (the pane opens the activity list instead).
 */
export function taskForNow(snap: AidlcSnapshot | null): number | null {
  if (!snap) return null
  const tasks = snap.tasks ?? []
  const known = (id: number): boolean => tasks.length === 0 || tasks.some(t => t.id === id)
  for (const r of snap.now?.refs ?? []) {
    const m = /task-0*(\d+)\.md$/u.exec(r.path)
    if (m && known(Number(m[1]))) return Number(m[1])
  }
  const named = /\bTask (\d+)\b/u.exec(`${snap.now?.title ?? ''} ${snap.now?.detail ?? ''}`)
  if (named && known(Number(named[1]))) return Number(named[1])
  const ap = snap.approvals.find(a => a.task != null)
  if (ap?.task != null) return ap.task
  return tasks.find(t => t.blocking?.human_step)?.id ?? tasks.find(t => t.blocking != null)?.id ?? null
}

/** The approval a Now card action is about: its own id, else the first open approval. */
export function approvalFor(snap: AidlcSnapshot | null, id: string | null | undefined): AidlcSnapshot['approvals'][number] | null {
  if (!snap) return null
  return (id ? snap.approvals.find(a => a.id === id) : undefined) ?? snap.approvals[0] ?? null
}

export type EscapeStep = 'tooltip' | 'why' | 'layer' | 'selection' | 'fullscreen' | 'none'

/** Where Escape was pressed: the pane is in full screen; focus is in a text field (composer, note, settings field). */
export interface EscapeWhere { full: boolean; inField: boolean }

/**
 * FINAL-DESIGN 13 Escape order inside the pane: close the tooltip or popover, close the layer, clear the
 * selection, leave full screen (mockup Escape handler, NOTES.md). Escape never leaves full screen while
 * focus is in a text field. Leaving is the host's to do: the pane only asks (`LEAVE_FULLSCREEN_EVENT` on
 * its root), the host's strip control and shortcut own full screen. Escape in the mini chat field is the
 * chat's own (it blurs the field) and never reaches here.
 */
export function escapeStep(ui: PaneUi, tipOpen: boolean, where: EscapeWhere = { full: false, inField: false }): { step: EscapeStep; patch: Partial<PaneUi> } {
  if (tipOpen) return { step: 'tooltip', patch: {} }
  if (ui.whyOpen) return { step: 'why', patch: { whyOpen: false } }
  if (ui.layer) return { step: 'layer', patch: { layer: null } }
  if (ui.sel) return { step: 'selection', patch: { sel: null } }
  if (where.full && !where.inField) return { step: 'fullscreen', patch: {} }
  return { step: 'none', patch: {} }
}

const TEXT_INPUT = /^(?:text|search|email|url|tel|password|number|date|datetime-local|month|time|week)$/u

/** A text field: a textarea, a text-like input, or editable content (Escape there never leaves full screen). */
export function isTextField(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') return TEXT_INPUT.test(((el as HTMLInputElement).type || 'text').toLowerCase())
  return (el as HTMLElement).isContentEditable === true
}

/** The in-flight rule (MASTER-PLAN A.5 item 5): an action stays disabled until a snapshot at or past its rev arrives, or 10 s pass. */
export const IN_FLIGHT_MS = 10_000
export function inFlightDone(waitRev: number | null, snapRev: number | null, since: number, now: number): 'landed' | 'timeout' | 'waiting' {
  if (waitRev != null && snapRev != null && snapRev >= waitRev) return 'landed'
  if (now - since >= IN_FLIGHT_MS) return 'timeout'
  return 'waiting'
}
