/**
 * Reference copies of the approved mockup's own functions (design/final/mockup.html, script
 * section), kept as close to the original text as TypeScript allows, so the ported modules can be
 * compared with the mockup output by output (MASTER-PLAN C.1 "golden" tests). Only the inputs are
 * adapted: the mockup reads a global run and global seat maps; here they are parameters.
 *
 * One intended difference, marked "(ref fix)": assignSeats skips an agent folded earlier in the
 * same pass (the mockup could seat a just-folded agent again within that pass).
 */
/* eslint-disable */

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

const GATES = ['G-REQ', 'G-DES', 'G-PLN', 'G-IMP', 'G-VAL', 'G-MRG', 'G-DEP', 'G-AUD']
const GCOL: any = { pass: 'var(--ok)', warn: 'var(--wait-fill)', fail: 'var(--bad)', running: 'var(--run)', waiting: 'var(--wait-fill)', skip: 'var(--line)', unknown: 'var(--ink-3)' }

export function polar(cx: number, cy: number, r: number, a: number) { const t = a * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)] }
export function arc(cx: number, cy: number, r: number, a0: number, a1: number) { const [x0, y0] = polar(cx, cy, r, a0), [x1, y1] = polar(cx, cy, r, a1); return `M${x0!.toFixed(2)} ${y0!.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1!.toFixed(2)} ${y1!.toFixed(2)}` }

/** t.gates is keyed by gate id: { 'G-REQ': { status } } */
export function gateRingSVG(t: any, size = 48) {
  const sw = size < 20 ? 2.4 : 3; const c = size / 2, rr = size / 2 - sw / 2 - 2; const gap = size >= 40 ? 10 : size >= 20 ? 14 : 20; let out = ''
  GATES.forEach((g, i) => { const a0 = -90 + i * 45 + gap / 2, a1 = -90 + (i + 1) * 45 - gap / 2; const st = t.gates[g].status
    out += `<path data-g="${i}" d="${arc(c, c, rr, a0, a1)}" stroke="${GCOL[st] || 'var(--idle-mark)'}" stroke-width="${sw}" ${st === 'unknown' ? `stroke-dasharray="${size < 20 ? '1.2 1.2' : '2 1.6'}"` : ''}${st === 'waiting' ? ' stroke-opacity=".55"' : ''}${st === 'skip' ? ' stroke-opacity=".6"' : ''} fill="none" stroke-linecap="butt"${st === 'running' ? ' class="ringrun" style="animation:pulse 1.6s ease-in-out infinite"' : ''}/>` })
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${out}</svg>`
}

export function modStats(c: any, mod: string) { const us = c.units.filter((u: any) => u.mod === mod); const k = (...s: string[]) => us.filter((u: any) => s.includes(u.state)).length
  return { total: us.length, verified: k('verified', 'integrated'), active: k('captured', 'translating', 'compiling', 'equivalence', 'reviewing'), failed: k('failed'), parked: k('parked'), queued: k('queued') } }

export function modRingSVG(c: any, mod: string, size = 48) {
  const s: any = modStats(c, mod); const cc = size / 2, rr = size / 2 - 3.5; let a = -90, out = `<circle cx="${cc}" cy="${cc}" r="${rr}" stroke="var(--line-2)" stroke-width="1.5" fill="none"/>`
  for (const [k, col] of [['verified', 'var(--ok)'], ['active', 'var(--run)'], ['failed', 'var(--bad)'], ['parked', 'var(--wait-fill)']] as [string, string][]) { const v = s[k]; if (!v) continue; const sweep = v / s.total * 360; if (sweep >= 359.9) out += `<circle cx="${cc}" cy="${cc}" r="${rr}" stroke="${col}" stroke-width="3" fill="none"/>`; else out += `<path d="${arc(cc, cc, rr, a, a + sweep)}" stroke="${col}" stroke-width="${k === 'parked' ? 2 : 3}" fill="none"/>`; a += sweep }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">${out}</svg>`
}
export function groupRingSVG(kind: string, size = 48) { const cc = size / 2, rr = size / 2 - 3.5; return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><circle cx="${cc}" cy="${cc}" r="${rr}" stroke="${kind === 'complete' ? 'var(--ok)' : 'var(--line-2)'}" stroke-width="${kind === 'complete' ? 3 : 1.5}" fill="none"/></svg>` }
export function curve(x0: number, y0: number, x1: number, y1: number) { const mx = (x0 + x1) / 2; return `M${x0.toFixed(1)} ${y0.toFixed(1)} C${mx.toFixed(1)} ${y0.toFixed(1)}, ${mx.toFixed(1)} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}` }

/** windowed(all, B) as of the mockup's r4 text (a hidden slot is not counted; a pending group of slots only is a slot). */
export function windowed(all: any[], B: number) {
  if (all.length <= B) return all
  const shown = new Set(all.filter(s => s.fl).map(s => s.key))
  const pend = all.filter(s => !s.fl && !s.done), comp = all.filter(s => s.done).reverse()
  const groupsNeeded = () => (comp.some(s => !shown.has(s.key)) ? 1 : 0) + (pend.some(s => !shown.has(s.key)) ? 1 : 0)
  let turn = 0
  while (shown.size + groupsNeeded() < B) { const src = (turn++ % 2 === 0 && pend.some(s => !shown.has(s.key))) || !comp.some(s => !shown.has(s.key)) ? pend : comp; const s = src.find(s => !shown.has(s.key)); if (!s) break; shown.add(s.key); if (shown.size + groupsNeeded() > B) { shown.delete(s.key); break } }
  const hidC = comp.filter(s => !shown.has(s.key)).length, hidPAll = pend.filter(s => !shown.has(s.key)), hidP = hidPAll.filter(s => s.kind !== 'slot').length   // (r4) a reserved slot is not a task
  const out = all.filter(s => shown.has(s.key))
  if (hidC) out.unshift({ key: 'g:complete', kind: 'group', group: 'complete', n: hidC })
  if (hidPAll.length) out.push(hidP ? { key: 'g:pending', kind: 'group', group: 'pending', n: hidP } : { key: 'g:pending', kind: 'slot' })
  return out
}

/**
 * stationsDisplay(r, maxSt) for a general run, before windowing: one entry per listed plan id, a
 * slot while its task does not exist (tasks: { id, status, fl }).
 */
export function stationsAll(planIds: number[], tasks: any[]) {
  const ids = planIds.length ? planIds : tasks.map(t => t.id)
  return ids.map(id => { const t = tasks.find(x => x.id === id); return t ? { key: 's:' + id, kind: 'task', id, done: t.status === 'complete', fl: t.fl } : { key: 's:' + id, kind: 'slot', id } })
}

/** layout(W, H, r) with stationsDisplay(r, maxSt) replaced by windowed(all, maxSt) and the staff count passed in. */
export function layout(W: number, H: number, all: any[], staffCount: number) {
  const top = 64, bottom = 56; let span = H - top - bottom
  const cx = clamp(0.12 * W, 96, 140)
  let stW = clamp(0.16 * W, 112, 168), agW = clamp(0.26 * W, 160, 300), gap = 70
  let ax = W - agW - 44
  const raw = () => ax - cx - gap - (34 + stW) - 40
  if (raw() < 80) { gap = 28 } if (raw() < 80) { stW = 100 } if (raw() < 80) { agW = Math.max(176, agW - (80 - raw())); ax = W - agW - 44 }
  const maxStations = Math.max(1, Math.floor(span / 84))
  const disp = windowed(all, maxStations); const N = disp.length
  let innerH = H; if (N > maxStations) { span = N * 84; innerH = top + bottom + span }
  const cy = top + span / 2
  const reach = clamp(ax - cx - gap - (34 + stW) - 40, 80, 300)
  const st = disp.map((s: any, i: number) => { const y = top + span * (i + 0.5) / N; const dy = (y - cy) / (span / 2); return Object.assign({}, s, { x: cx + 40 + reach * (1 - 0.42 * dy * dy), y }) })
  const S = Math.floor((span + 40) / 44); const y0 = top + span / 2 - (S - 1) * 44 / 2
  const seatY = (k: number) => y0 + k * 44
  const staffY = (k: number) => cy + 114 + k * 44; const staffX = Math.max(30, cx - 44)
  let maxStaff = 0; while (maxStaff < 3 && staffY(maxStaff) + 16 <= innerH - bottom) maxStaff++
  const ghostsY = st.length ? [] : [0, 1, 2].map(i => { const y = top + span * (i + 0.5) / 3, dy = (y - cy) / (span / 2); return { y, x: cx + 40 + reach * (1 - 0.42 * dy * dy) } })
  let staffLW = Math.min(320, ax - 40 - (staffX + 23))
  const staffRows = Math.max(1, Math.min(maxStaff, staffCount))
  for (const s of st.concat(ghostsY)) if (s.y > staffY(0) - 60 && s.y < staffY(staffRows - 1) + 60) staffLW = Math.min(staffLW, s.x - 26 - (staffX + 23) - 14)
  staffLW = clamp(staffLW, 70, 320)
  return { W, H: innerH, top, bottom, span, cx, cy, stW, agW, ax, S, seatY, st, reach, staffX, staffY, maxStaff, staffLW, orchLW: Math.min(180, 2 * cx - 16), ghostsY }
}

/**
 * assignSeats(L, r) with the global maps passed in (`m`) and wallNow() as `now`. Agents:
 * { id, station (raw id or null), startedAt, status, doneWall, stationWall, gone }.
 */
export function assignSeats(L: any, agents: any[], m: { seats: Map<string, number>; seatStation: Map<string, any>; staffSeats: Map<string, number> }, now: number) {
  const { seats, seatStation, staffSeats } = m
  const liveA = agents.filter(a => !a.gone)
  const ids = new Set(liveA.map(a => a.id))
  const ag = (id: string) => agents.find(a => a.id === id)
  for (const id of [...seats.keys()]) if (!ids.has(id)) { seats.delete(id); seatStation.delete(id) }
  for (const id of [...staffSeats.keys()]) if (!ids.has(id)) staffSeats.delete(id)
  const stY = (key: any) => { const s = L.st.find((s: any) => s.key === 's:' + key); return s ? s.y : null }
  if ([...seats.values()].some(k => k >= L.S)) { const keep = [...seats.keys()].map(id => ag(id)).sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1)); seats.clear(); keep.forEach(a => { seats.set(a.id, -1) }) }
  for (const a of liveA) { if (a.station == null || !seats.has(a.id)) continue; if (seatStation.get(a.id) !== a.station && now - a.stationWall >= 2000 && stY(a.station) != null) { seats.set(a.id, -1) } }
  const order = liveA.slice().sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1))
  const freeSeats = () => { const used = new Set([...seats.values()].filter(k => k >= 0)); const f: number[] = []; for (let k = 0; k < L.S; k++) if (!used.has(k)) f.push(k); return f }
  for (const a of order) {
    if (a.gone) continue // (ref fix)
    if (a.station == null) { if (!staffSeats.has(a.id)) { const used = new Set(staffSeats.values()); let k = 0; while (used.has(k)) k++; if (k < L.maxStaff) staffSeats.set(a.id, k) } continue }
    if (seats.has(a.id) && seats.get(a.id)! >= 0) continue
    const y = stY(a.station); if (y == null) { seats.delete(a.id); continue }
    let free = freeSeats()
    if (!free.length) { const lingering = order.filter(b => b.station != null && seats.get(b.id)! >= 0 && (b.status === 'done' || b.status === 'failed')).sort((x, z) => (x.doneWall || 0) - (z.doneWall || 0))[0]
      if (lingering) { lingering.gone = true; seats.delete(lingering.id); free = freeSeats() } }
    if (!free.length) { seats.delete(a.id); continue }
    free.sort((p, q) => Math.abs(L.seatY(p) - y) - Math.abs(L.seatY(q) - y) || p - q)
    seats.set(a.id, free[0]!); seatStation.set(a.id, a.station)
  }
}

/** The lane allocation of timelineModel: agents { id, startedAt, endedAt, status }. Returns laneOf and the lane count. */
export function timelineLanes(agents: any[]) {
  const order = agents.slice().sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1))
  const laneEnd: (number | null)[] = [Infinity]; const laneOf: any = {}
  for (const a of order) { let k = -1; for (let i = 1; i < laneEnd.length; i++) { if (laneEnd[i] != null && laneEnd[i]! < a.startedAt - 13 * 60000) { k = i; break } }
    if (k < 0) { laneEnd.push(null); k = laneEnd.length - 1 }
    laneEnd[k] = a.endedAt == null || a.status === 'running' ? Infinity : a.endedAt; laneOf[a.id] = k }
  return { laneOf, lanes: laneEnd.length }
}

/** The mockup's statusWord over its own task shape (gates keyed by id, deps, a held/paused run). */
export function statusWord(r: any, t: any) {
  const HARD: any = { 'G-REQ': true, 'G-DES': false, 'G-PLN': true, 'G-IMP': true, 'G-VAL': false, 'G-MRG': true, 'G-DEP': false, 'G-AUD': true }
  const NAME: any = { 'G-REQ': 'Intake', 'G-DES': 'Design', 'G-PLN': 'Planning', 'G-IMP': 'Implementation', 'G-VAL': 'Validation', 'G-MRG': 'Integration', 'G-DEP': 'Deploy readiness', 'G-AUD': 'Audit' }
  if (t.status === 'complete') return ['Complete', 'ok']
  if (r.paused && t.pausedWord) return [t.pausedWord, 'ink2']
  if (Object.values(t.gates).some((g: any) => g.status === 'waiting') || (r.held && r.held.task === t.id)) return ['Waiting for you', 'wait']
  const retry = r.agents.find((a: any) => a.station === t.id && !a.gone && a.status === 'running' && a.attempt > 1)
  if (retry) return [`Retrying, attempt ${retry.attempt}`, 'run']
  const chk = GATES.find(g => t.gates[g].status === 'running'); if (chk) return [`Checking ${NAME[chk]}`, 'run']
  const f = GATES.find(g => t.gates[g].status === 'fail' && HARD[g]); if (f) return [`Failed at ${NAME[f]}`, 'bad']
  if (t.status === 'review') return ['In review', 'run']
  if (t.status === 'in_progress') return ['In progress', 'run']
  const depsDone = t.deps.every((d: any) => { const x = r.tasks.find((y: any) => y.id === d); return x && x.status === 'complete' })
  return depsDone ? ['Ready', 'idle'] : ['Up next', 'idle']
}

/** Every `d="..."` in an SVG string, in order. */
export function paths(svg: string): string[] {
  return [...svg.matchAll(/ d="([^"]+)"/gu)].map(m => m[1]!)
}
