/**
 * Small pure helpers of the lanes package: token names for inline SVG paint, the per-section lane keys
 * and DOM names (mockup laneEl), and the keyboard walk between lane headers (mockup keydown handler).
 */

import { clsSel } from '../../styles/cls.js'
import { FOLDING } from '../../motion/engine.js'

/**
 * The model's geometry speaks the mockup's token names (`var(--ok)`); inside the pane every token is
 * prefixed (`var(--aidlc-ok)`), so SVG strokes and inline colours go through this.
 */
export function paint(value: string): string {
  return value.replace(/var\(--(?!aidlc-)/gu, 'var(--aidlc-')
}

/** A lane's section as the mockup names it in its keys: in flight, "Up next", "Complete". */
export type LaneSection = 'flight' | 'next' | 'done'

/**
 * One key per section (FINAL-DESIGN 10 r4 rule 4): a lane that moves between sections folds out where it
 * was and grows in where it now belongs. Mockup `el.dataset.flip = (sec || 'lane') + ':' + key`.
 */
export function laneFlip(section: LaneSection, key: string): string {
  return `${section === 'flight' ? 'lane' : section === 'next' ? 'up' : 'done'}:${key}`
}

/** The mockup's DOM name of a lane header and its detail: `lh-f-t-41`, `ld-up-t-44` (mockup laneEl `id`). */
export function laneDomKey(section: LaneSection, key: string): string {
  return `${section === 'flight' ? 'f' : section === 'next' ? 'up' : 'done'}-${key.replace(/[^a-z0-9]/giu, '-')}`
}

const LANE_HEADER = `button${clsSel('lane-h')}`

/**
 * Up and Down move between lane headers (FINAL-DESIGN 13, mockup keydown): every lane header of the pane
 * in document order, in flight, "Up next" and "Complete" alike; a header that is folding out is skipped.
 * Returns the header to focus, or null at either end.
 */
export function nextLaneHeader(from: HTMLElement, dir: 1 | -1): HTMLElement | null {
  const scope: ParentNode = from.closest(clsSel('root')) ?? from.ownerDocument
  const all = Array.from(scope.querySelectorAll<HTMLElement>(LANE_HEADER)).filter(h => h === from || !h.closest('.' + FOLDING))
  const i = all.indexOf(from)
  if (i < 0) return null
  return all[i + dir] ?? null
}
