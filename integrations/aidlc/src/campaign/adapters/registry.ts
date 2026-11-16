/**
 * The v1 adapters and the build evidence that says which ones were proven on a real toolchain.
 * `liveVerified` comes from the build's evidence file (`cortex-next/build/ADAPTERS.json`), copied
 * into BUILD_EVIDENCE at release; anything not listed there is false. The label is per pair (F.5
 * item 2): "C++ to Rust verified live" or "C++ to Rust full loop not live-verified" (`liveLabel`).
 */

import { liveLabel } from '../live-label.js'
import type { AdapterId } from '../types.js'
import { ADAPTER_IDS } from '../types.js'
import { cppToRust } from './cpp-rust.js'
import { jsToTs } from './js-ts.js'
import { pyToGo } from './py-go.js'
import { detectProject, refactorAdapter } from './refactor.js'
import type { PairAdapter } from './types.js'

export interface AdapterEvidence {
  v: 1
  adapters: Partial<Record<AdapterId, { liveVerified: boolean; scenario: string | null; at: string | null }>>
}

/** Release evidence (rewritten from ADAPTERS.json by the release step; empty means nothing is live-verified). */
const BUILD_EVIDENCE: AdapterEvidence = { v: 1, adapters: {} }

/** Read ADAPTERS.json text defensively; a bad file proves nothing. */
export function parseAdapterEvidence(text: string): AdapterEvidence {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { v: 1, adapters: {} } }
  const out: AdapterEvidence = { v: 1, adapters: {} }
  if (typeof raw !== 'object' || raw === null) return out
  const adapters = (raw as { adapters?: unknown }).adapters
  if (typeof adapters !== 'object' || adapters === null) return out
  for (const id of ADAPTER_IDS) {
    const entry = (adapters as Record<string, unknown>)[id]
    if (typeof entry !== 'object' || entry === null) continue
    const e = entry as { liveVerified?: unknown; scenario?: unknown; at?: unknown }
    out.adapters[id] = { liveVerified: e.liveVerified === true, scenario: typeof e.scenario === 'string' ? e.scenario : null, at: typeof e.at === 'string' ? e.at : null }
  }
  return out
}

export function liveVerified(id: AdapterId, evidence: AdapterEvidence = BUILD_EVIDENCE): boolean {
  return evidence.adapters[id]?.liveVerified === true
}

/**
 * The per-pair label the design, the announcement's "Why" layer, the pane and the docs use (F.5
 * item 2), from the same build evidence as `liveVerified`.
 */
export function liveVerifiedLabel(id: AdapterId, evidence: AdapterEvidence = BUILD_EVIDENCE): string {
  return liveLabel(id, liveVerified(id, evidence))
}

/** The adapter for an id; the refactor adapter is fitted to the project found in the workspace. */
export function adapterFor(id: AdapterId, workspacePaths: readonly string[] = []): PairAdapter {
  switch (id) {
    case 'cpp->rust': return cppToRust
    case 'js->ts': return jsToTs
    case 'py->go': return pyToGo
    case 'refactor:in-place': return refactorAdapter(detectProject(workspacePaths))
  }
}

/** The adapter for a detected pair (`{ from: 'C++', to: 'Rust' }` or language ids), or null. */
export function adapterForPair(pair: { from: string; to: string }): PairAdapter | null {
  const norm = (s: string): string => s.trim().toLowerCase()
  for (const adapter of [cppToRust, jsToTs, pyToGo]) {
    const from = [norm(adapter.label.from), ...adapter.detectNames.source, ...adapter.sourceLangs]
    const to = [norm(adapter.label.to), ...adapter.detectNames.target, ...(adapter.targetLang === null ? [] : [adapter.targetLang])]
    if (from.includes(norm(pair.from)) && to.includes(norm(pair.to))) return adapter
  }
  return null
}

/** Language and framework names per adapter, for the intent scorer's pair table. */
export function pairTable(): { id: AdapterId; source: string[]; target: string[] }[] {
  return [cppToRust, jsToTs, pyToGo].map(a => ({ id: a.id, source: [a.label.from.toLowerCase(), ...a.detectNames.source], target: [a.label.to.toLowerCase(), ...a.detectNames.target] }))
}

export { cppToRust, jsToTs, pyToGo, refactorAdapter, detectProject }
export { PAIR_NAMES, liveLabel, liveLabelForPair } from '../live-label.js'
