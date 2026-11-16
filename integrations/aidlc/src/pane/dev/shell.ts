/**
 * Host chrome for the stand-alone harness: the mockup's fake conversation (`renderConvo`) and the dock
 * tab chip (`chipState`). In the app these are Cortex's own chat and the client's live chip (A20); the
 * harness draws the mockup's stand-ins so its pictures pair with the mockup's (MASTER-PLAN C.2, C.3).
 */

import { counts, nf, phases, verifiedN } from './mock.js'
import type { Player } from './player.js'

export type ConvoItem =
  | { kind: 'you'; text: string }
  | { kind: 'ai'; text: string }
  | { kind: 'sys'; text: string }
  | { kind: 'tool'; text: string }

export interface ConvoView { title: string; repo: string; items: ConvoItem[]; offChip: boolean; model: string; placeholder: string }

export function convoView(p: Player): ConvoView {
  const scn = p.scenario; const r = p.run; const isT = r !== null && r.kind === 'translation'
  const userText = isT ? 'Port libgeo from C++ to Rust. It is about 48k lines. Behaviour has to stay identical: our downstream tests compare outputs byte for byte.'
    : 'Move invoice export to a streaming pipeline. It has to handle the 3M-row accounts without timing out, support Parquet, and we need an audit trail for downloads.'
  const items: ConvoItem[] = []
  if (scn === 'off' || scn === 'notinit') {
    items.push({ kind: 'you', text: 'Can you look at why the nightly export job times out for big accounts?' })
    items.push({ kind: 'ai', text: 'The job loads every invoice row into memory before writing. For accounts above roughly a million rows that exceeds the worker limit.' })
  } else {
    items.push({ kind: 'you', text: userText })
    if (isT && r !== null && r.detect !== null) items.push({ kind: 'sys', text: r.stopped ? 'Campaign stopped. Nothing was deleted.' : `Translation campaign detected: C++ to Rust, ${r.detect.lines.toLocaleString('en-US')} lines in ${nf(r.detect.files)} files. Nothing in the source changes until you approve the design.` })
    items.push({ kind: 'tool', text: 'aidlc_status' })
    for (const m of r?.chat ?? []) items.push(m.who === 'you' ? { kind: 'you', text: m.text } : { kind: 'ai', text: m.text.slice(0, m.shown) })
  }
  return {
    title: r !== null ? r.title : 'Export job timeouts', repo: r !== null ? r.repo : 'billing-service', items, offChip: scn === 'off',
    model: 'deepseek-v4.1-flash-1017', placeholder: 'Reply, or ask the orchestrator to change the plan',
  }
}

/** The host forces full screen under this window width (mockup `setMode`; the app's `AUTO_FULLSCREEN_PX`). */
export const HOST_FULL_UNDER_PX = 768

/**
 * The pane asked the host to leave full screen (`LEAVE_FULLSCREEN_EVENT`, its last Escape step): the
 * harness leaves, as the mockup's `setMode('docked', 'strip')` does, only from full screen and never
 * under 768 px (the app's `leaveFullscreenFrom` rule).
 */
export function leavesFullscreen(fullscreen: boolean, width: number): boolean {
  return fullscreen && width >= HOST_FULL_UNDER_PX
}

/** Mockup `chipState`: [dot tone, live text] of the dock tab. */
export function chipState(p: Player): [string, string] {
  const r = p.run; const scn = p.scenario
  if (r === null || scn === 'off' || scn === 'notinit') return ['', '']
  if (p.loading) return p.loadFailed ? ['bad', 'Kit problem'] : ['run', 'Starting']   // (r3) the same word as the card
  if (r.kitDown !== undefined) return ['bad', 'Kit problem']
  if (r.paused !== undefined) return ['idle', 'Paused']
  if (r.finished) return ['ok', 'Done']
  if (r.approval !== null || r.held !== undefined || (r.question !== undefined && r.question !== null)) return ['wait', 'Needs you']
  if (r.kind === 'translation' && r.campaign !== null && r.campaign.stage === 'running') return ['run', `${nf(verifiedN(r.campaign))}/${nf(r.campaign.units.length)}`]
  const { done, total } = counts(r); const P = phases(r)
  if (total > 0 && r.phase >= P.findIndex(x => x.name === 'Implementation')) return ['run', `${String(done)}/${String(total)}`]
  return ['run', (P[r.phase] ?? P[0]!).name]
}
