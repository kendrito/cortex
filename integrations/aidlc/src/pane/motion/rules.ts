/**
 * The motion rules as pure functions (FINAL-DESIGN 10, the r3 rules and the r4 speed budget; mockup
 * `durFor`, `LM_*`, `lmFrame`). No DOM and no clock: the engine (engine.ts) feeds them, the tests drive
 * them with a fake clock.
 *
 * Layout motion (heights in a column) is one speed budget per column: every block keeps one velocity
 * that new data retargets (it continues from where it is drawn), it eases in by capped acceleration and
 * out over about 70 ms, and the sum of all speeds in one column stays at or under 0.5 px/ms. One step
 * covers at most 10 ms, so nothing moves more than 5 px between two drawn frames.
 *
 * Map glides (a worker's own re-seat, a station sliding) use the distance rule
 * `min(2200, max(base, 2.6 ms per px))`, ease-in-out; a node entering keeps its 560 ms.
 */

/** px/ms: the speed budget of one column. */
export const LM_V = 0.5
/** px/ms2: acceleration cap (ease in). */
export const LM_ACC = 0.0045
/** ms: the ease-out time constant (last stretch at d / tau). */
export const LM_TAU = 70
/** px/ms: never slower than this, so a block always lands. */
export const LM_VMIN = 0.05
/** ms: one step never covers more than this, even after a long frame. */
export const LM_DT = 10
/** px: a block within this of its target, moving slower than LM_REST_V, lands. */
export const LM_REST_D = 0.35
export const LM_REST_V = 0.03

/** Ease-in-out of map glides (FINAL-DESIGN 10 r3 rule 7). */
export const EASE_IO = 'cubic-bezier(.42,0,.58,1)'

/** ms: base durations from the motion table. */
export const MS = {
  nodeEnter: 560, edgeDraw: 420, swap: 220, status: 250, ripple: 600,
  handoffTravel: 760, handoffHold: 500, handoffReduced: 1200,
  rowGrow: 300, fold: 350, laneGlide: 350, nowFade: 320, laneOpen: 300, chevron: 250,
  layer: 280, ghostOut: 150, labelIn: 260, cell: 350, segment: 500, maxGlide: 2200,
} as const

/**
 * Distance rule (FINAL-DESIGN 10 r2, r3 rule 7; mockup `durFor`): a glide of `d` px lasts
 * `max(base, 2.6 ms per px)`, capped at 2.2 s, so nothing moves more than about 10 px in one 60 Hz frame.
 */
export function durFor(d: number, base: number): number {
  return Math.min(MS.maxGlide, Math.max(base, Math.abs(d) * 2.6))
}

/** A worker's own re-seat or a station glide on the map, as the CSS duration string (mockup renderMap). */
export function reseatDuration(d: number): string {
  return `${String(Math.round(durFor(d, MS.nodeEnter)))}ms, 400ms`
}

/** One moving block, as the budget sees it. */
export interface MotionState {
  cur: number
  tgt: number
  v: number
  /** The column the block belongs to: the budget is shared by every block of one root. */
  root: unknown
}

/** The step length the engine uses for a frame at `t` after one at `last` (0: the first frame, 16 ms). */
export function stepDt(t: number, last: number): number {
  return last ? Math.max(1, Math.min(LM_DT, t - last)) : 16
}

/** True when a block is at rest and can land on its target. */
export function atRest(m: Pick<MotionState, 'cur' | 'tgt' | 'v'>): boolean {
  return Math.abs(m.tgt - m.cur) < LM_REST_D && Math.abs(m.v) < LM_REST_V
}

/** The speed a block wants this step, before the column budget (ease in by capped acceleration, ease out by d / tau). */
export function wantedSpeed(m: Pick<MotionState, 'cur' | 'tgt' | 'v'>, dt: number): number {
  const d = m.tgt - m.cur
  const want = Math.sign(d) * Math.min(LM_V, Math.max(Math.abs(d) / LM_TAU, LM_VMIN))
  let v = m.v
  if (Math.sign(want) !== Math.sign(v) || Math.abs(want) > Math.abs(v)) v += Math.max(-LM_ACC * dt, Math.min(LM_ACC * dt, want - v))
  else v = want
  return v
}

/**
 * One frame for a set of blocks (mockup `lmFrame`): blocks at rest land; the others get their wanted
 * speed, scaled per column so the column's summed speed stays within LM_V, and move by `v * dt`
 * without overshooting. Mutates the states; returns the blocks that landed and whether any still moves.
 */
export function stepMotion<T extends MotionState>(items: readonly T[], dt: number): { landed: T[]; live: boolean } {
  const landed: T[] = []
  const moving: { it: T; v: number }[] = []
  const sums = new Map<unknown, number>()
  for (const it of items) {
    if (atRest(it)) { it.cur = it.tgt; it.v = 0; landed.push(it); continue }
    const v = wantedSpeed(it, dt)
    moving.push({ it, v })
    sums.set(it.root, (sums.get(it.root) ?? 0) + Math.abs(v))
  }
  for (const { it, v } of moving) {
    const sum = sums.get(it.root) ?? 0
    const k = sum > LM_V ? LM_V / sum : 1
    it.v = v * k
    const d0 = it.tgt - it.cur
    it.cur += it.v * dt
    if ((it.tgt - it.cur) * d0 <= 0) { it.cur = it.tgt; it.v = 0 }
  }
  return { landed, live: moving.length > 0 }
}

/**
 * Runs a set of blocks to rest with a fixed frame interval (fake clock), as the tests and the budget
 * checks do. Returns the time taken and the largest move of any block in one frame.
 */
export function simulate<T extends MotionState>(items: T[], frameMs = 1000 / 60, maxMs = 10_000): { ms: number; maxStep: number; maxColumnSpeed: number } {
  let t = 0, last = 0, maxStep = 0, maxColumnSpeed = 0
  let live = items.slice()
  while (live.length && t < maxMs) {
    t += frameMs
    const dt = stepDt(t, last); last = t
    const before = live.map(i => i.cur)
    const { landed } = stepMotion(live, dt)
    const sums = new Map<unknown, number>()
    live.forEach((it, i) => {
      maxStep = Math.max(maxStep, Math.abs(it.cur - before[i]!))
      sums.set(it.root, (sums.get(it.root) ?? 0) + Math.abs(it.v))
    })
    for (const s of sums.values()) maxColumnSpeed = Math.max(maxColumnSpeed, s)
    live = live.filter(it => !landed.includes(it))
  }
  return { ms: t, maxStep, maxColumnSpeed }
}
