/**
 * What the stand-alone harness hands the pane (dev/harness.tsx). `source` and `actions` are the contract
 * doors (A.4); `dev` carries what only a scripted run has: the mini chat fixture, the simulated clock and
 * the mockup's initial UI parameters. A08a's `Pane` takes `source` and `actions` and, when present, reads
 * `dev` (requests/A04.md); the placeholder pane reads the same props.
 */

import type { PaneActions, PaneSource } from '../../contract/index.js'
import type { MiniChatView } from './chat-fixture.js'
import type { DevReplay } from './source.js'

export interface DevChatHost {
  get(): MiniChatView | null
  subscribe(onChange: () => void): () => void
  /** Send from the mini chat; `queued` while the orchestrator works. Null for an empty message. */
  send(text: string): { queued: boolean } | null
}

export interface DevPaneProps {
  source: PaneSource
  actions: PaneActions
  dev?: {
    chat: DevChatHost
    /** The scripted clock in ms; elapsed times and "hh:mm" read from it instead of Date.now(). */
    clock: () => number
    /**
     * Initial UI state from the URL: view (map or timeline), the open lane ('t:43', 'm:geom'), the selection
     * ('task:43'), and a layer to open on load (`layer=settings` or `scn=settings`: the per-repo settings layer
     * of A.8b, as if the header gear had been clicked; requests/A04.md, A08a).
     */
    ui: { view: 'map' | 'timeline' | null; open: string | null; sel: string | null; layer?: 'settings' | null }
    /** False with &noroute=1: this build cannot approve from the pane (the model's `PaneUi.approveRoute`). */
    approveRoute: boolean
    /**
     * The linger windows for the model's fold, in ms of `clock()`; the pane passes them as
     * `PaneUi.lingerMs` (`doneMs`) and `PaneUi.failedLingerMs` (`failedMs`) (requests/A04.md item 10);
     * absent, the product's 20 s / 60 s apply. The harness passes `DEMO_LINGER`, both non-finite: the
     * SOURCE folds. The mockup folds on wall time (6 s / speed, failed 60 s / speed) and keeps folding
     * while its run clock stands still, so the scripted clock cannot carry the rule; instead the tree
     * holds exactly the agents the mockup still draws (one leaves it the moment the mock folds it, on the
     * source's fold timer) and `team.history` keeps the newest segment of every agent the mockup counted
     * in its task's "n done"; agents folded without a count have no segment on their task.
     */
    linger?: { doneMs: number; failedMs: number }
    /**
     * The steps the source fast-forwarded before the current input (`DevSource.replay`, requests/A04.md
     * item 14). When `replay().id` differs from the batch the pane derived last, the pane derives every
     * frame in order (`derive(frame.input, ui, frame.clock, memo)`, carrying the memo, views discarded)
     * and then the current input from that memo, in the same render and before that render's paint; it
     * never notifies or paints per frame. That gives the activity list the lines the mockup's event log
     * holds for the skipped steps. Absent (the product), there is nothing to replay.
     */
    replay?: () => DevReplay
  }
}

/** Window event the harness sends for "Answer in chat" in full screen (declared once, in the chat's leaf module). */
export { FOCUS_CHAT_EVENT } from '../chat/events.js'

/**
 * Event the pane dispatches on its root (not bubbling) when Escape has nothing else to close in full screen
 * (declared once, in the shell's leaf module, so the harness does not load the pane module, which
 * `scripts/build-dev.mjs` swaps in). The harness listens in the capture phase on the pane host
 * (requests/A08a.md item 47).
 */
export { LEAVE_FULLSCREEN_EVENT } from '../components/shell/events.js'
