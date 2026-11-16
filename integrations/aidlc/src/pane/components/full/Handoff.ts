/**
 * Handoff pulses on the map (FINAL-DESIGN 6.4, 10; mockup `pulse`): for each handoff the model lists in
 * `view.map.pulses` (the newest step's handoffs, also on the first painted frame, as the mockup pulses the
 * newest handoffs on its first render; a drawn pulse stays listed for PULSE_KEEP_MS, 1 s, so it is drawn
 * once by key even when a derive repeats), a dotted arc fades in between the two agents, a
 * 3.5 px dot travels it in 760 ms on the pane's frame clock, the arc holds 500 ms and fades. Reduced
 * motion: the arc is held 1.2 s with no dot. Drawing is the shell's `runPulse`; this hook decides when,
 * draws each pulse once (by key), and removes whatever is still drawn when the map goes away.
 *
 * Memory (D.1 "no detached nodes, DOM flat over 4 h"): a pulse's cancel holds its arc and dot, so it is
 * kept only while the pulse can still be on screen (`pulseLife`) and dropped after; the keys already
 * drawn are only those of the current list.
 */

import { useEffect, useRef, type RefObject } from 'react'
import type { MapView } from '../../model/index.js'
import type { MotionEngine } from '../../motion/engine.js'
import { runPulse } from '../../motion/pulse.js'
import { MS } from '../../motion/rules.js'

/** True when SVG paths can measure their length (a browser; not jsdom, where nothing can travel). */
function svgGeometry(doc: Document): boolean {
  const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path') as unknown as { getTotalLength?: unknown }
  return typeof p.getTotalLength === 'function'
}

/** ms after which a pulse has left the map: travel, hold and the 300 ms fade; the held arc when motion is reduced. */
export function pulseLife(reduced: boolean): number {
  return reduced ? MS.handoffReduced : MS.handoffTravel + MS.handoffHold + 300
}

export function useHandoffPulses(group: RefObject<SVGGElement>, pulses: MapView['pulses'] | null, engine: MotionEngine): void {
  // keys of the current list already drawn (or skipped): a key is drawn once
  const done = useRef<ReadonlySet<string>>(new Set())
  // cancels of the pulses that may still be drawn, and the timers that drop them
  const live = useRef(new Set<() => void>())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const g = group.current
    if (!g || !pulses) return
    const keys = new Set<string>()
    for (const p of pulses) {
      keys.add(p.key)
      if (done.current.has(p.key)) continue
      const reduced = engine.reduced()
      if (!reduced && !svgGeometry(g.ownerDocument)) continue
      const cancel = runPulse(g, p.d, { clock: engine.clock, reduced, setTimer: (fn, ms) => setTimeout(fn, ms) })
      live.current.add(cancel)
      const t = setTimeout(() => { timers.current.delete(t); live.current.delete(cancel) }, pulseLife(reduced))
      timers.current.add(t)
    }
    done.current = keys
  }, [group, pulses, engine])
  useEffect(() => {
    const l = live.current, ts = timers.current
    return () => {
      for (const t of ts) clearTimeout(t)
      ts.clear()
      for (const c of l) c()
      l.clear()
    }
  }, [])
}
