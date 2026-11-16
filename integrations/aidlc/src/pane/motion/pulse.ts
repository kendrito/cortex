/**
 * The handoff pulse (FINAL-DESIGN 6.4 and 10; mockup `pulse`): a dotted arc fades in between two agents,
 * a dot travels it in 760 ms (ease-in-out), the arc holds 500 ms and fades. Reduced motion: the arc is
 * held for 1.2 s with no dot. The only per-frame work besides layout glides, and only while it travels.
 */

import type { FrameClock } from './clock.js'
import { MS } from './rules.js'

const SVG = 'http://www.w3.org/2000/svg'

/** Ease-in-out used for the travelling dot (mockup). */
function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
}

export interface PulseHost {
  clock: FrameClock
  reduced: boolean
  setTimer: (fn: () => void, ms: number) => unknown
}

/** Draws one pulse into `group` (an SVG <g>). Returns a cancel function that removes it at once. */
export function runPulse(group: SVGGElement, d: string, host: PulseHost): () => void {
  const doc = group.ownerDocument
  const path = doc.createElementNS(SVG, 'path')
  path.setAttribute('d', d)
  path.setAttribute('class', 'aidlc-edge aidlc-hand')
  group.appendChild(path)
  let cancelled = false
  const remove = (): void => { cancelled = true; path.remove(); dot?.remove(); stop?.() }
  let stop: (() => void) | null = null
  let dot: SVGCircleElement | null = null
  host.clock.run(() => { if (!cancelled) path.classList.add('aidlc-on'); return false })
  if (host.reduced) { host.setTimer(() => { if (!cancelled) path.remove() }, MS.handoffReduced); return remove }
  dot = doc.createElementNS(SVG, 'circle')
  dot.setAttribute('r', '3.5')
  dot.setAttribute('class', 'aidlc-pulsedot')
  group.appendChild(dot)
  const len = path.getTotalLength()
  const t0 = host.clock.now()
  stop = host.clock.run(now => {
    if (cancelled || !dot) return false
    const t = Math.min(1, (now - t0) / MS.handoffTravel)
    const p = path.getPointAtLength(easeInOutQuad(t) * len)
    dot.setAttribute('cx', String(p.x)); dot.setAttribute('cy', String(p.y))
    if (t < 1) return true
    dot.remove()
    host.setTimer(() => { if (cancelled) return; path.classList.remove('aidlc-on'); host.setTimer(() => { path.remove() }, 300) }, MS.handoffHold)
    return false
  })
  return remove
}
