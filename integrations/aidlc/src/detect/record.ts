/**
 * From a decision to the durable `plugin:aidlc/detect` payload (contract `Detect`) and the few
 * sentences the host writes outside the pane: the transcript system card (FINAL-DESIGN 5.5, the
 * mockup's `sys-card`) and the one-time mention. The pane's own strip copy lives in the pane.
 * Every string respects the record caps (12 signals of at most 200 characters, names of at most
 * 40). Pure.
 */

import { RECORD_CAPS } from '../contract/index.js'
import type { Detect } from '../contract/index.js'
import type { IntentResult } from './score.js'
import { cap, formatCount } from './text.js'
import { compileTable, DEFAULT_PAIR_TABLE, languageIdsOf } from './table.js'
import type { PairTable } from './table.js'
import { statsOf } from './workspace.js'
import type { WorkspaceSummary } from './workspace.js'

/**
 * Lines and files the announcement counts: the source language of a translation, all code otherwise.
 * Zero files (no summary, or a scan that ran out of time) means "not known": `detectSizeText` then
 * leaves the size out.
 */
function countsFor(result: IntentResult, summary: WorkspaceSummary | null, pairTable: PairTable = DEFAULT_PAIR_TABLE): { lines: number; files: number } {
  if (!summary) return { lines: 0, files: 0 }
  if (result.kind === 'translation' && result.sides) {
    const compiled = compileTable(pairTable)
    const id = result.sides.from.id.split('@')[0] ?? ''
    const ids = languageIdsOf(compiled, id)
    if (ids.length > 0) return statsOf(summary, ids)
  }
  return { lines: summary.code.lines, files: summary.code.files }
}

const toIso = (at: Date | number | string): string => {
  const date = at instanceof Date ? at : new Date(at)
  const time = date.getTime()
  return new Date(Number.isFinite(time) ? time : 0).toISOString()
}

/**
 * The `plugin:aidlc/detect` payload for an entered (or announced) detection. Signals are the
 * positive and explanatory ones in plain words, strongest first, within the record caps.
 */
export function toDetectRecord(result: IntentResult, summary: WorkspaceSummary | null, at: Date | number | string, pairTable: PairTable = DEFAULT_PAIR_TABLE): Detect {
  const { lines, files } = countsFor(result, summary, pairTable)
  const signals = result.signals
    .filter(signal => signal.points >= 0)
    .map(signal => cap(signal.text, RECORD_CAPS.signal))
    .slice(0, RECORD_CAPS.signals)
  const pair = result.pair ? { from: cap(result.pair.from, RECORD_CAPS.language), to: cap(result.pair.to, RECORD_CAPS.language) } : null
  return {
    kind: result.kind,
    pair,
    lines: Math.max(0, Math.round(lines)),
    files: Math.max(0, Math.round(files)),
    score: Math.min(1, Math.max(0, result.points / 100)),
    signals,
    reversible: true,
    at: toIso(at),
    stopped: false,
  }
}

/** The same detection, stopped by the person (nothing is deleted; FINAL-DESIGN 5.5). */
export function stoppedDetect(detect: Detect): Detect {
  return detect.stopped ? detect : { ...detect, stopped: true }
}

/** The stopped detection, restarted by "start campaign". */
export function restartedDetect(detect: Detect, at: Date | number | string): Detect {
  return { ...detect, stopped: false, at: toIso(at) }
}

/**
 * The size clause of an announcement ("48,210 lines in 312 files"), or null when no file was
 * counted: the scan ran out of time, the summary was missing, or the source language has no file
 * yet. A size of "0 lines in 0 files" is never written; the sentence then goes without the clause.
 * The pane strip and every other announcement of a detection use this same rule.
 */
export function detectSizeText(detect: Pick<Detect, 'lines' | 'files'>): string | null {
  const files = Number.isFinite(detect.files) ? Math.max(0, Math.round(detect.files)) : 0
  if (files === 0) return null
  const lines = Number.isFinite(detect.lines) ? Math.max(0, Math.round(detect.lines)) : 0
  return `${formatCount(lines)} ${lines === 1 ? 'line' : 'lines'} in ${formatCount(files)} ${files === 1 ? 'file' : 'files'}`
}

/** The transcript system card for a campaign detection, as the mockup writes it; null for general. */
export function campaignCardText(detect: Detect): string | null {
  if (detect.kind === 'general') return null
  if (detect.stopped) return 'Campaign stopped. Nothing was deleted.'
  const size = detectSizeText(detect)
  // The lead is the strip's (pane copy DETECT.detected). The tail is the mockup's transcript card
  // sentence; the strip's Why footer is a different mockup string ("the campaign design").
  const tail = 'Nothing in the source changes until you approve the design.'
  if (detect.kind === 'translation' && detect.pair) {
    return `Translation campaign detected: ${detect.pair.from} to ${detect.pair.to}${size === null ? '' : `, ${size}`}. ${tail}`
  }
  if (detect.kind === 'translation') return `Translation campaign detected${size === null ? '' : `: ${size}`}. ${tail}`
  return `Large refactor detected${size === null ? '' : `: ${size}`}. ${tail}`
}

/** The single mention for a borderline request that was not confirmed, or for `autoStart: suggest`. */
export function mentionText(result: IntentResult): string {
  if (result.track === 'general') {
    return 'This looks like work that needs a plan. Say "/aidlc on" to run it under AIDLC with tracked tasks and gates.'
  }
  const what = result.kind === 'refactor' ? 'a refactor campaign' : 'a translation campaign'
  const pair = result.pair && result.kind === 'translation' ? ` (${result.pair.from} to ${result.pair.to})` : ''
  return `This looks like it could be ${what}${pair}. Say "start campaign" if you want one.`
}
