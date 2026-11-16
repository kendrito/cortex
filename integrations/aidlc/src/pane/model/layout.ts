/**
 * Map geometry (FINAL-DESIGN 6.2), ported from the mockup's layout, stationsDisplay and windowed.
 * A pure function of the map box, the ordered station list and the number of staff agents.
 * Nothing here is tied to a scenario: N and every id come from the data.
 */

export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))

/**
 * One entry of the full station list, in plan order. A `slot` reserves the position of a task the
 * plan lists before that task exists (mockup stationsDisplay), so stations already drawn never
 * glide when a planned task arrives: only entering nodes move. Slots draw nothing.
 */
export interface StationEntry {
  key: string                  // "s:42", "s:poly"
  kind: 'task' | 'mod' | 'slot'
  id: number | string
  done: boolean                // complete task, or a module whose units are all verified or parked
  fl: boolean                  // in flight
}
export interface GroupEntry { key: 'g:complete' | 'g:pending'; kind: 'group'; group: 'complete' | 'pending'; n: number }
/** The bottom position when every hidden pending entry is a slot: reserved, drawn as nothing (mockup windowed r4). */
export interface PendingSlotEntry { key: 'g:pending'; kind: 'slot' }
export type DisplayEntry = StationEntry | GroupEntry | PendingSlotEntry
export type PlacedStation = DisplayEntry & { x: number; y: number }

/**
 * Station windowing (6.2 item 4, mockup windowed r4): every station in flight is shown; the rest
 * of the budget is filled alternately with the nearest pending and the most recently completed
 * stations; hidden completed stations become one group at the top, hidden pending ones one group
 * at the bottom. A hidden slot is not counted in the pending group, and a pending group made only
 * of slots is itself a slot.
 */
export function windowed(all: readonly StationEntry[], budget: number): DisplayEntry[] {
  if (all.length <= budget) return all.slice()
  const shown = new Set(all.filter(s => s.fl).map(s => s.key))
  const pend = all.filter(s => !s.fl && !s.done)
  const comp = all.filter(s => s.done).reverse()
  const hidden = (list: readonly StationEntry[]) => list.some(s => !shown.has(s.key))
  const groupsNeeded = () => (hidden(comp) ? 1 : 0) + (hidden(pend) ? 1 : 0)
  let turn = 0
  while (shown.size + groupsNeeded() < budget) {
    const src = (turn++ % 2 === 0 && hidden(pend)) || !hidden(comp) ? pend : comp
    const s = src.find(x => !shown.has(x.key))
    if (!s) break
    shown.add(s.key)
    if (shown.size + groupsNeeded() > budget) { shown.delete(s.key); break }
  }
  const hidC = comp.filter(s => !shown.has(s.key)).length
  const hidPAll = pend.filter(s => !shown.has(s.key))
  const hidP = hidPAll.filter(s => s.kind !== 'slot').length
  const out: DisplayEntry[] = all.filter(s => shown.has(s.key))
  if (hidC) out.unshift({ key: 'g:complete', kind: 'group', group: 'complete', n: hidC })
  if (hidPAll.length) out.push(hidP ? { key: 'g:pending', kind: 'group', group: 'pending', n: hidP } : { key: 'g:pending', kind: 'slot' })
  return out
}

export interface MapLayout {
  W: number; H: number           // H is the inner height (taller than the box when stations scroll)
  top: number; bottom: number; span: number
  cx: number; cy: number
  stW: number; agW: number; ax: number
  S: number; y0: number          // seats: count and the first seat's y (pitch 44)
  st: PlacedStation[]
  reach: number
  staffX: number; maxStaff: number; staffLW: number; orchLW: number
  ghosts: { x: number; y: number }[]   // three ghost stations before the plan exists
  scrolls: boolean
}

export const SEAT_PITCH = 44
export const STATION_PITCH = 84

export function seatY(L: Pick<MapLayout, 'y0'>, k: number): number { return L.y0 + k * SEAT_PITCH }
export function staffY(L: Pick<MapLayout, 'cy'>, k: number): number { return L.cy + 114 + k * SEAT_PITCH }

/**
 * The 6.2 formulas plus the mockup's fit rule for narrow boxes (shrink the edge gap, then the
 * labels, before stations collide with agents). `staffCount` is the number of visible staff agents.
 */
export function layout(W: number, H: number, all: readonly StationEntry[], staffCount: number): MapLayout {
  const top = 64, bottom = 56
  let span = H - top - bottom
  const cx = clamp(0.12 * W, 96, 140)
  let stW = clamp(0.16 * W, 112, 168), agW = clamp(0.26 * W, 160, 300), gap = 70
  let ax = W - agW - 44
  const raw = () => ax - cx - gap - (34 + stW) - 40
  if (raw() < 80) gap = 28
  if (raw() < 80) stW = 100
  if (raw() < 80) { agW = Math.max(176, agW - (80 - raw())); ax = W - agW - 44 }
  const maxStations = Math.max(1, Math.floor(span / STATION_PITCH))
  const disp = windowed(all, maxStations)
  const N = disp.length
  let innerH = H
  const scrolls = N > maxStations
  if (scrolls) { span = N * STATION_PITCH; innerH = top + bottom + span }
  const cy = top + span / 2
  const reach = clamp(ax - cx - gap - (34 + stW) - 40, 80, 300)
  const xAt = (y: number) => { const dy = (y - cy) / (span / 2); return cx + 40 + reach * (1 - 0.42 * dy * dy) }
  const st: PlacedStation[] = disp.map((s, i) => { const y = top + span * (i + 0.5) / N; return { ...s, x: xAt(y), y } })
  const S = Math.floor((span + 40) / SEAT_PITCH)
  const y0 = top + span / 2 - (S - 1) * SEAT_PITCH / 2
  const sY = (k: number) => cy + 114 + k * SEAT_PITCH
  const staffX = Math.max(30, cx - 44)
  let maxStaff = 0
  while (maxStaff < 3 && sY(maxStaff) + 16 <= innerH - bottom) maxStaff++
  const ghosts = st.length ? [] : [0, 1, 2].map(i => { const y = top + span * (i + 0.5) / 3; return { x: xAt(y), y } })
  let staffLW = Math.min(320, ax - 40 - (staffX + 23))
  const staffRows = Math.max(1, Math.min(maxStaff, staffCount))
  for (const s of [...st, ...ghosts]) if (s.y > sY(0) - 60 && s.y < sY(staffRows - 1) + 60) staffLW = Math.min(staffLW, s.x - 26 - (staffX + 23) - 14)
  staffLW = clamp(staffLW, 70, 320)
  return { W, H: innerH, top, bottom, span, cx, cy, stW, agW, ax, S, y0, st, reach, staffX, maxStaff, staffLW, orchLW: Math.min(180, 2 * cx - 16), ghosts, scrolls }
}

/** Full-screen breakpoints by pane width (3.2). */
export type FullLayoutKind = 'wide' | 'drawer' | 'stacked' | 'narrow'
export function fullLayoutKind(paneWidth: number): FullLayoutKind {
  if (paneWidth >= 1180) return 'wide'
  if (paneWidth >= 860) return 'drawer'
  if (paneWidth >= 560) return 'stacked'
  return 'narrow'
}

/** Docked container-query classes (3.1): pills shrink under 400 px, elapsed hides under 360, titles wrap from 480. */
export function dockedWidthFlags(paneWidth: number): { smallRail: boolean; hideElapsed: boolean; wrapTitles: boolean } {
  return { smallRail: paneWidth < 400, hideElapsed: paneWidth < 360, wrapTitles: paneWidth >= 480 }
}
