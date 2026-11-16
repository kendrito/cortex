/**
 * Map node motion (mockup renderMap's `place` and the enter/re-seat glides, FINAL-DESIGN 10 and r3
 * rule 7). Nodes are absolutely positioned and moved with `transform` only. A node that enters starts
 * at its origin (the agent that handed off, its station, or the orchestrator), fades in and glides to its
 * seat in 560 ms with its label hidden until the last part of the glide (r4); placeholders leave first
 * (150 ms), so a first station waits for them. A node's own re-seat lasts `max(560 ms, 2.6 ms per px)`,
 * ease-in-out. Each node records when it entered and when its seat last changed
 * (`data-aidlc-born`, `data-aidlc-reseat`), the jump probe's exemption.
 */

import { EASE_IO, MS, reseatDuration } from './rules.js'

const ENTER = 'aidlc-enter'
const ARRIVING = 'aidlc-arr'

interface Placed { t: string; x: number; y: number }
const placed = new WeakMap<HTMLElement, Placed>()

/** Moves a node to a top-left position (px). Returns the distance moved, 0 when it did not move. */
export function placeAt(el: HTMLElement, x: number, y: number): number {
  const t = `translate(${String(Math.round(x))}px, ${String(Math.round(y))}px)`
  const p = placed.get(el)
  if (p && p.t === t) return 0
  el.style.transform = t
  placed.set(el, { t, x, y })
  return p ? Math.hypot(x - p.x, y - p.y) : 0
}

export interface EnterOptions {
  /** Top-left of the origin node, or null to appear in place. */
  from: { x: number; y: number } | null
  reduced: boolean
  /** Ghost stations are leaving in this update: wait for them (r3 rule 6). */
  afterGhosts: boolean
  now: number
  setTimer: (fn: () => void, ms: number) => unknown
}

/** A node's first appearance (mockup renderMap, isNew branch). Call once per id (enter-once). */
export function enterNode(el: HTMLElement, to: { x: number; y: number }, o: EnterOptions): void {
  el.dataset.aidlcBorn = String(o.now)
  if (o.from && !o.reduced) {
    el.classList.add(ENTER, ARRIVING)
    o.setTimer(() => { el.classList.remove(ARRIVING) }, o.afterGhosts ? 450 : 300)
    placeAt(el, o.from.x, o.from.y)
    void el.offsetWidth // start the transition from the origin
    if (o.afterGhosts) { el.style.transitionDelay = `${String(MS.ghostOut)}ms`; o.setTimer(() => { el.style.transitionDelay = '' }, 900) }
    el.classList.remove(ENTER)
  }
  placeAt(el, to.x, to.y)
}

/** A node that is already on the map moves (its own re-seat or a station glide). */
export function glideNode(el: HTMLElement, to: { x: number; y: number }, reduced: boolean, now: number): void {
  if (!reduced) el.style.transitionTimingFunction = EASE_IO
  const d = placeAt(el, to.x, to.y)
  if (d > 0) {
    el.dataset.aidlcReseat = String(now)
    if (!reduced) el.style.transitionDuration = reseatDuration(d)
  }
}
