/**
 * When a session runs under AIDLC (MASTER-PLAN A.3 step 1, A.3 "Failure handling", A.8). Pure.
 *   - A session is AIDLC-active by its own folded state: a `plugin:aidlc/activate` record (by a
 *     person's `/aidlc on`, or by auto-start), or the old `/aidlc on` command records. Activation
 *     works mid-session (the legacy "before the first message only" rule is gone).
 *   - The plugin switch: a session whose run is still open keeps its own active state (and its
 *     guards) when the plugin is switched off on the Plugins page; only new activations are
 *     refused. That closes the legacy race where switching the plugin off dropped the guards of a
 *     running session.
 */

import type { AidlcLive, AidlcRecords, Detect, RunState } from '../contract/index.js'
import { campaignCardText } from '../detect/record.js'
import type { Settings } from './settings.js'

const TERMINAL: ReadonlySet<RunState> = new Set(['finished', 'cancelled', 'failed'])

/** True while a run is neither finished, cancelled nor failed. */
export function runOpen(live: Pick<AidlcLive, 'run'>): boolean {
  return live.run !== null && !TERMINAL.has(live.run.state)
}

/** Is the session governed by AIDLC now (guards, tools, guide, ticks)? */
export function isGoverned(live: Pick<AidlcLive, 'active' | 'run'>, settings: Pick<Settings, 'enabled'>): boolean {
  return live.active && (settings.enabled || runOpen(live))
}

/** Why `/aidlc on` is refused, or null when it may proceed (turning off is always allowed). */
export function activationRefusal(settings: Pick<Settings, 'enabled'>, on: boolean): string | null {
  return on && !settings.enabled ? 'AIDLC is switched off. Turn it on from its card on the Plugins page first.' : null
}

/** The activation record for a person's command. */
export function activationRecord(on: boolean, by: 'user' | 'auto', reason: string | null = null): AidlcRecords['plugin:aidlc/activate'] {
  return { on, by, reason: reason === null ? null : reason.slice(0, 400) }
}

/** The transcript system card for an activation record (A.3; FINAL-DESIGN 5.5 `sys-card`). */
export function activationCardText(record: AidlcRecords['plugin:aidlc/activate'], installed: boolean): string {
  if (!record.on) return 'AIDLC is off for this session.'
  const setup = installed ? '' : ' Set it up in this workspace from the AIDLC pane; nothing is written before you click.'
  if (record.by === 'auto') {
    const why = record.reason === null || record.reason.trim() === '' ? 'this request needs a plan' : record.reason.trim().replace(/\.+$/u, '')
    return `AIDLC started for this session: ${why}. Approvals stay with you.${setup}`
  }
  return `AIDLC is on for this session. Approvals stay with you.${setup}`
}

/** The transcript system card for a detection record (null for a general detection: the activation card covers it). */
export function detectionCardText(detect: Detect): string | null {
  return campaignCardText(detect)
}

/** The short summary line a notice row shows. */
export function cardSummary(text: string): string {
  const first = text.split(/(?<=\.)\s/u)[0] ?? text
  return first.length > 120 ? `${first.slice(0, 119)}…` : first
}
