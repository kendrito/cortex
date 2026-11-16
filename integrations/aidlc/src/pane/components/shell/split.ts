/**
 * Resizable panels of the full-screen pane (owner request 2026-11-15, DEVIATIONS row 133): the arithmetic
 * behind the three splitters of `FullShell`, kept pure so it is tested without layout.
 *
 * - Plan column (wide layout only, 1180 px and up): at least 220 px, at most 45 % of the width, and never so
 *   wide that the map keeps less than 420 px.
 * - Right column (wide and drawer layouts, 860 px and up): at least 300 px, at most 50 %, the map keeps 420 px.
 * - Mini chat: at least its 46 px bar; a height under 120 px snaps to the bar (the person's collapse); at most
 *   what leaves the inspector 120 px. fitRight still squeezes it when the column truly has no room.
 * - Stacked (under 860 px): no splitter, today's sizes.
 *
 * Sizes are the person's preferences; the drawn size is the preference clamped to the pane's width now, so a
 * narrower window clamps and a wider one gives the preference back. They are stored per browser under one
 * key (`aidlc-panel-sizes`), in memory first, and a stored value that is not a sane number is ignored.
 */

export const SPLIT = {
  planMin: 220,
  planMaxFrac: 0.45,
  rightMin: 300,
  rightMaxFrac: 0.5,
  mapMin: 420,
  chatBar: 46,
  chatSnap: 120,
  inspKeep: 120,
  step: 16,
  bigStep: 64,
} as const

/** The splitters' accessible names (owner request: "Resize plan column", "Resize details column", "Resize chat"). */
export const SPLIT_LABELS = { plan: 'Resize plan column', side: 'Resize details column', chat: 'Resize chat' } as const

export type SplitLayout = 'wide' | 'drawer' | 'stacked'

/** The layout the splitters follow, from the pane's width (the same breakpoints as the sheet). */
export function splitLayout(paneWidth: number): SplitLayout {
  return paneWidth >= 1180 ? 'wide' : paneWidth >= 860 ? 'drawer' : 'stacked'
}

/** Which splitters a layout draws. */
export function splittersFor(layout: SplitLayout): { plan: boolean; right: boolean; chat: boolean } {
  return layout === 'wide' ? { plan: true, right: true, chat: true } : layout === 'drawer' ? { plan: false, right: true, chat: true } : { plan: false, right: false, chat: false }
}

/** The person's sizes (null: the design's default). */
export interface PanelSizes { plan: number | null; right: number | null; chat: number | null }

export const NO_SIZES: PanelSizes = { plan: null, right: null, chat: null }

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** The sheet's default plan column: clamp(256px, 22cqw, 288px). */
export function defaultPlan(w: number): number { return Math.round(clamp(w * 0.22, 256, 288)) }
/** The sheet's default right column: clamp(320px, 28cqw, 368px) wide, 320 px in the drawer layout. */
export function defaultRight(w: number, layout: SplitLayout): number { return layout === 'wide' ? Math.round(clamp(w * 0.28, 320, 368)) : 320 }

export interface Bounds { min: number; max: number }

/** The plan column's range with the right column at `right` px. */
export function planBounds(w: number, right: number): Bounds {
  const max = Math.floor(Math.min(w * SPLIT.planMaxFrac, w - right - SPLIT.mapMin))
  return { min: SPLIT.planMin, max: Math.max(SPLIT.planMin, max) }
}

/** The right column's range with the plan column at `plan` px (0 when it is a drawer). */
export function rightBounds(w: number, plan: number): Bounds {
  const max = Math.floor(Math.min(w * SPLIT.rightMaxFrac, w - plan - SPLIT.mapMin))
  return { min: SPLIT.rightMin, max: Math.max(SPLIT.rightMin, max) }
}

/**
 * The drawn column widths for the person's preferences at pane width `w` (re-clamped on every width).
 * Each preference is first held in its own range; if the map would then keep less than 420 px, a column at
 * its default gives way first (with both sized, the right column), then the other, each down to its minimum
 * (never a horizontal scrollbar: 220 + 300 + 420 fits in 1180 px, and 300 + 420 in 860 px).
 */
export function fitColumns(w: number, layout: SplitLayout, prefs: Pick<PanelSizes, 'plan' | 'right'>): { plan: number; right: number } {
  if (layout === 'stacked') return { plan: 0, right: 0 }
  let plan = layout === 'wide' ? clamp(prefs.plan ?? defaultPlan(w), SPLIT.planMin, Math.max(SPLIT.planMin, w * SPLIT.planMaxFrac)) : 0
  let right = clamp(prefs.right ?? defaultRight(w, layout), SPLIT.rightMin, Math.max(SPLIT.rightMin, w * SPLIT.rightMaxFrac))
  let over = plan + right + SPLIT.mapMin - w
  // a column at the design's default gives way before one the person sized; both sized: the right column first
  const planFirst = layout === 'wide' && prefs.plan === null && prefs.right !== null
  const givePlan = (): void => { if (over > 0 && layout === 'wide') { const d = Math.min(over, plan - SPLIT.planMin); plan -= d; over -= d } }
  const giveRight = (): void => { if (over > 0) { const d = Math.min(over, right - SPLIT.rightMin); right -= d; over -= d } }
  if (planFirst) { givePlan(); giveRight() } else { giveRight(); givePlan() }
  return { plan: Math.round(plan), right: Math.round(right) }
}

/** The chat's range when the inspector and the chat share `share` px (the column minus the strip and the Now card). */
export function chatBounds(share: number): Bounds {
  return { min: SPLIT.chatBar, max: Math.max(SPLIT.chatSnap, Math.floor(share - SPLIT.inspKeep)) }
}

/** A dragged chat height: under 120 px it snaps to the 46 px bar, otherwise it is held under `max`. */
export function snapChat(h: number, max: number): number {
  if (h < SPLIT.chatSnap) return SPLIT.chatBar
  return Math.round(Math.min(h, Math.max(SPLIT.chatSnap, max)))
}

/** A dragged column width held in its range. */
export function clampTo(v: number, b: Bounds): number { return Math.round(clamp(v, b.min, b.max)) }

/**
 * A key on a splitter. `value` is the panel's size now, `grow` the key that makes the panel bigger
 * ('ArrowRight' for the plan column, 'ArrowLeft' for the right column, 'ArrowUp' for the chat).
 * Returns the new size, 'reset' (Enter: back to the default) or null (not a splitter key).
 * The chat (`chat` true) skips the band under 120 px: one step down from 120 is the bar, one up from the bar is 120.
 */
export function keyTarget(key: string, shift: boolean, value: number, b: Bounds, grow: 'ArrowRight' | 'ArrowLeft' | 'ArrowUp', chat = false): number | 'reset' | null {
  const shrink = grow === 'ArrowRight' ? 'ArrowLeft' : grow === 'ArrowLeft' ? 'ArrowRight' : 'ArrowDown'
  const step = shift ? SPLIT.bigStep : SPLIT.step
  let next: number
  if (key === 'Enter') return 'reset'
  else if (key === 'Home') next = b.min
  else if (key === 'End') next = b.max
  else if (key === grow) next = value + step
  else if (key === shrink) next = value - step
  else return null
  if (chat && next > SPLIT.chatBar && next < SPLIT.chatSnap) next = next > value ? SPLIT.chatSnap : SPLIT.chatBar
  return clampTo(next, b)
}

/* ------------------------------------------------------------------ persistence */

export const SIZES_KEY = 'aidlc-panel-sizes'
/** Sizes above this are not a real panel (a corrupt or hand-edited value): ignored. */
const SANE_MAX = 8000

interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void }
function storage(): KV | null {
  try { return (globalThis as { localStorage?: KV }).localStorage ?? null } catch { return null }
}

/** Memory first (a page without storage keeps the sizes for its life). */
let memory: PanelSizes | null = null

function sane(v: unknown, min: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= SANE_MAX ? Math.round(v) : null
}

/** Parses a stored value; anything that is not a sane size is ignored (null). Exposed for tests. */
export function parseSizes(raw: string | null | undefined): PanelSizes {
  if (raw == null || raw === '') return NO_SIZES
  let o: unknown
  try { o = JSON.parse(raw) } catch { return NO_SIZES }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return NO_SIZES
  const r = o as Record<string, unknown>
  return { plan: sane(r.plan, SPLIT.planMin), right: sane(r.right, SPLIT.rightMin), chat: sane(r.chat, SPLIT.chatSnap) }
}

export function readSizes(): PanelSizes {
  if (memory) return memory
  let raw: string | null = null
  try { raw = storage()?.getItem(SIZES_KEY) ?? null } catch { raw = null }
  memory = parseSizes(raw)
  return memory
}

export function writeSizes(s: PanelSizes): void {
  memory = s
  try {
    const kv = storage()
    if (!kv) return
    if (s.plan === null && s.right === null && s.chat === null) { if (kv.removeItem) kv.removeItem(SIZES_KEY); else kv.setItem(SIZES_KEY, '{}') }
    else kv.setItem(SIZES_KEY, JSON.stringify(s))
  } catch { /* private mode or blocked storage: memory only */ }
}

/** Tests: forget the sizes held in memory. */
export function resetSizesMemory(): void { memory = null }
