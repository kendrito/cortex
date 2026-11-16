/**
 * The tab chip's live state (FINAL-DESIGN 5.1, mockup `chipState`): "AIDLC" plus a state dot and a short
 * suffix, drawn in the dock strip by the `sidebar.right.pane.tab.title` seat, outside the pane. It is the
 * model's own `chipView` rule (src/pane/model/model.ts) evaluated without a whole `derive()`, so the chip
 * costs nothing per frame; test/client/chip.spec.ts checks it equals `derive().view.chip` on every step
 * of the scripted scenarios, so the chip and the pane never disagree (FINAL-DESIGN 11 item 11).
 *
 * | Run state            | Dot  | Suffix                    |
 * | off / not set up     | none | none                      |
 * | loading              | run  | "Starting" (9 r2)         |
 * | loading failed       | bad  | "Kit problem"             |
 * | before tasks exist   | run  | phase name ("Planning")   |
 * | tasks running        | run  | "2/6"                     |
 * | campaign running     | run  | "122/214"                 |
 * | needs the person     | wait | "Needs you"               |
 * | kit problem          | bad  | "Kit problem"             |
 * | paused               | idle | "Paused"                  |
 * | finished             | ok   | "Done"                    |
 *
 * "Done" is for a run whose work is done. A run with a live campaign (not stopped, not cancelled) can be
 * closed "finished" before the campaign is (the final checks still run, or the evidence does not pass yet;
 * defect N14): then the chip goes on down the table (needs the person, the unit count, the phase name) and
 * reads "Done" only when `campaign.stage === 'done'`.
 */

import type { AidlcSnapshot } from '../contract/index.js'
import { CHIP, currentPhase, nf, phasesFor, planned, totalUnits, verifiedUnits } from '../pane/model/index.js'
import type { ChipView, Tone } from '../pane/model/index.js'

const mk = (dot: Tone | null, text: string): ChipView => ({ dot, text, aria: 'AIDLC' + (text ? ', ' + text : '') })

/**
 * Tasks closed and planned, counted as the model counts them (`omittedDone` in src/pane/model/model.ts):
 * above the 400 cap the tasks not sent are counted, not listed, and `done_count` is the workspace's done
 * count (archived tasks included), so it only fills the omitted part and done never exceeds the total.
 */
function taskTotals(snap: AidlcSnapshot): { done: number; total: number } {
  if (!snap.tasks) return { done: 0, total: 0 }
  let complete = 0
  for (const t of snap.tasks) if (t.status === 'complete') complete++
  const omitted = snap.tasks_omitted
  const done = omitted > 0 ? complete + Math.min(omitted, Math.max(0, snap.done_count - complete)) : complete
  return { done, total: snap.tasks.length + omitted }
}

export function chipFor(snap: AidlcSnapshot | null, loadFailed: boolean): ChipView {
  if (!snap) return loadFailed ? mk('bad', CHIP.kitProblem) : mk('run', CHIP.starting)
  if (!snap.session.active || !snap.workspace.installed) return mk(null, '')
  if (!snap.kit.ok) return mk('bad', CHIP.kitProblem)
  const state = snap.run?.state
  if (state === 'paused') return mk('idle', CHIP.paused)
  const stopped = !!snap.detect?.stopped
  const camp = snap.campaign && !stopped && snap.campaign.stage !== 'cancelled' ? snap.campaign : null
  if (state === 'finished' && (!camp || camp.stage === 'done')) return mk('ok', CHIP.done)
  const k = snap.now?.kind
  if (k === 'approval' || k === 'held' || k === 'question' || state === 'waiting_human' || state === 'held') return mk('wait', CHIP.needsYou)
  if (camp && camp.stage === 'running' && planned(camp)) return mk('run', `${nf(verifiedUnits(camp))}/${nf(totalUnits(camp))}`)
  const phases = phasesFor(snap)
  const cur = currentPhase(snap, phases)
  const { done, total } = taskTotals(snap)
  const impl = phases.findIndex(p => p.key === 'implementation')
  if (total && cur >= impl) return mk('run', `${nf(done)}/${nf(total)}`)
  return mk('run', (phases[cur] ?? phases[0]!).name)
}

/** The tone of a run state for the session row dot (B09 #6628): only states that ask for a look draw a dot. */
export function rowTone(state: string | null | undefined): Tone | null {
  switch (state) {
    case 'running': return 'run'
    case 'waiting_human':
    case 'held': return 'wait'
    case 'paused': return 'idle'
    case 'failed': return 'bad'
    default: return null
  }
}

export const ROW_WORD: Readonly<Record<string, string>> = {
  running: 'AIDLC run working', waiting_human: 'AIDLC run needs you', held: 'AIDLC run needs you', paused: 'AIDLC run paused', failed: 'AIDLC run failed',
}
