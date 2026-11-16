/**
 * The per-pair verification label of MASTER-PLAN F.5 item 2: the pane, the design, the docs and
 * the release note use the same words, "C++ to Rust verified live" or "C++ to Rust full loop not
 * live-verified". Pure and free of Node imports, so the pane can use it with the block's pair.
 */

import type { AdapterId } from './types.js'

/** The name of each pair as the release note writes it. */
export const PAIR_NAMES: Readonly<Record<AdapterId, string>> = {
  'cpp->rust': 'C++ to Rust',
  'js->ts': 'JavaScript to TypeScript',
  'py->go': 'Python to Go',
  'refactor:in-place': 'In-place refactor',
}

/** The label for an adapter: verified live, or the full loop not live-verified. */
export function liveLabel(id: AdapterId, verified: boolean): string {
  return verified ? `${PAIR_NAMES[id]} verified live` : `${PAIR_NAMES[id]} full loop not live-verified`
}

/** Pair labels as the adapters write them (`label.from`, `label.to`), for a block that carries only its pair. */
const PAIR_IDS: readonly { from: string; to: string; id: AdapterId }[] = [
  { from: 'c++', to: 'rust', id: 'cpp->rust' },
  { from: 'javascript', to: 'typescript', id: 'js->ts' },
  { from: 'python', to: 'go', id: 'py->go' },
  { from: 'current code', to: 'refactored code', id: 'refactor:in-place' },
]

/** The same label from a campaign block's pair; an unknown pair is named by its own words. */
export function liveLabelForPair(pair: { from: string; to: string }, verified: boolean): string {
  const norm = (s: string): string => s.trim().toLowerCase()
  const hit = PAIR_IDS.find(p => p.from === norm(pair.from) && p.to === norm(pair.to))
  if (hit !== undefined) return liveLabel(hit.id, verified)
  const name = `${pair.from.trim()} to ${pair.to.trim()}`
  return verified ? `${name} verified live` : `${name} full loop not live-verified`
}
