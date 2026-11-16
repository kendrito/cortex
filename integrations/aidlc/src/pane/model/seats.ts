/**
 * The agent seat table (FINAL-DESIGN 6.3), ported from the mockup's assignSeats and freeSeats.
 * A seat belongs to its agent for life; the only move an agent makes is its own, after it has
 * been on a new station for 2 s; a resize keeps indexes unless the column shrank below one in
 * use; assignment runs in spawn order (startedAt, then id), so two clients agree.
 *
 * Pure: the previous table goes in, a new table comes out. The caller keeps it between renders.
 */

import { seatY, type MapLayout } from './layout.js'

export interface SeatState {
  readonly seats: ReadonlyMap<string, number>          // agent id -> seat index; -1 while a re-seat is pending
  readonly seatStation: ReadonlyMap<string, string>    // agent id -> station key the seat was taken for
  readonly staffSeats: ReadonlyMap<string, number>     // staff agent id -> row under the orchestrator
}

export const EMPTY_SEATS: SeatState = { seats: new Map(), seatStation: new Map(), staffSeats: new Map() }

export interface SeatAgent {
  id: string
  stationKey: string | null      // the layout key of its station ("s:42"), null for staff
  startedAt: number
  endedAt: number | null
  lingering: boolean             // finished or failed, still drawn
  working: boolean               // running (counts toward "+n more working" when unseated)
  stationSince: number           // wall time it arrived on its current station
}

export interface SeatResult {
  state: SeatState
  folded: string[]               // lingering agents folded at once because the column was full
  overflow: string[]             // working agents with no seat ("+n more working")
  staffOver: number              // staff agents beyond the stack ("+n")
}

/** Re-seat debounce for an agent that changed station (6.3 rule 3). */
export const RESEAT_AFTER_MS = 2000

const bySpawn = (a: SeatAgent, b: SeatAgent) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function freeSeats(seats: ReadonlyMap<string, number>, S: number): number[] {
  const used = new Set([...seats.values()].filter(k => k >= 0))
  const out: number[] = []
  for (let k = 0; k < S; k++) if (!used.has(k)) out.push(k)
  return out
}

/**
 * Assign seats for the visible agents. `agents` holds every agent drawn on the map (working and
 * lingering); `now` is wall time. Returns the next table and what had to fold or overflow.
 */
export function assignSeats(prev: SeatState, L: Pick<MapLayout, 'S' | 'y0' | 'st' | 'maxStaff'>, agents: readonly SeatAgent[], now: number): SeatResult {
  const seats = new Map(prev.seats)
  const seatStation = new Map(prev.seatStation)
  const staffSeats = new Map(prev.staffSeats)
  const ids = new Set(agents.map(a => a.id))
  for (const id of [...seats.keys()]) if (!ids.has(id)) { seats.delete(id); seatStation.delete(id) }
  for (const id of [...staffSeats.keys()]) if (!ids.has(id)) staffSeats.delete(id)
  const stY = (key: string | null): number | null => {
    if (key == null) return null
    // A slot reserves a position for a planned task that does not exist yet: no seat beside it.
    const s = L.st.find(x => x.key === key && x.kind !== 'slot')
    return s ? s.y : null
  }
  const order = agents.slice().sort(bySpawn)
  // Resize rule: keep indexes; only when an occupied index no longer exists, re-seat everyone in spawn order.
  if ([...seats.values()].some(k => k >= L.S)) {
    const keep = order.filter(a => seats.has(a.id))
    seats.clear()
    for (const a of keep) seats.set(a.id, -1)
  }
  // A worker that changed station re-seats only itself, after 2 s on the new station.
  for (const a of agents) {
    if (a.stationKey == null || !seats.has(a.id)) continue
    if (seatStation.get(a.id) !== a.stationKey && now - a.stationSince >= RESEAT_AFTER_MS && stY(a.stationKey) != null) seats.set(a.id, -1)
  }
  const folded: string[] = []
  const overflow: string[] = []
  let staffOver = 0
  const gone = new Set<string>()
  for (const a of order) {
    if (gone.has(a.id)) continue
    if (a.stationKey == null) {
      seats.delete(a.id); seatStation.delete(a.id)
      if (!staffSeats.has(a.id)) {
        const used = new Set(staffSeats.values())
        let k = 0
        while (used.has(k)) k++
        if (k < L.maxStaff) staffSeats.set(a.id, k)
      }
      if (!staffSeats.has(a.id)) staffOver++
      continue
    }
    staffSeats.delete(a.id)
    const have = seats.get(a.id)
    if (have != null && have >= 0) continue
    const y = stY(a.stationKey)
    if (y == null) { seats.delete(a.id); continue }
    let free = freeSeats(seats, L.S)
    if (!free.length) {
      // The column is full: the oldest lingering finished agent folds at once (6.3 rule 4).
      const lingering = order
        .filter(b => !gone.has(b.id) && b.stationKey != null && (seats.get(b.id) ?? -1) >= 0 && b.lingering)
        .sort((x, z) => (x.endedAt ?? 0) - (z.endedAt ?? 0))[0]
      if (lingering) { gone.add(lingering.id); folded.push(lingering.id); seats.delete(lingering.id); seatStation.delete(lingering.id); free = freeSeats(seats, L.S) }
    }
    if (!free.length) { seats.delete(a.id); if (a.working) overflow.push(a.id); continue }
    free.sort((p, q) => Math.abs(seatY(L, p) - y) - Math.abs(seatY(L, q) - y) || p - q)
    seats.set(a.id, free[0]!)
    seatStation.set(a.id, a.stationKey)
  }
  // Agents still at -1 (their new station is not on the map yet) keep no seat.
  for (const [id, k] of [...seats]) if (k < 0) { seats.delete(id); seatStation.delete(id) }
  return { state: { seats, seatStation, staffSeats }, folded, overflow, staffOver }
}

/** The earliest wall time a pending station change becomes a re-seat, or null. */
export function nextReseatAt(state: SeatState, agents: readonly SeatAgent[], now: number): number | null {
  let at: number | null = null
  for (const a of agents) {
    if (a.stationKey == null || !state.seats.has(a.id)) continue
    if (state.seatStation.get(a.id) !== a.stationKey) {
      const due = a.stationSince + RESEAT_AFTER_MS
      if (due > now && (at == null || due < at)) at = due
    }
  }
  return at
}
