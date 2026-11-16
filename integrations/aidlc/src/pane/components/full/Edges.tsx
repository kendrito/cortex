/**
 * Map edges (FINAL-DESIGN 6.4; mockup renderMap, edges part): one SVG path per edge, keyed. A new edge
 * draws itself over 420 ms (dash offset, `--len` from the path's own length) and keeps its first state
 * class while it draws; a leaving edge fades (`out`, 260 ms). A worker's edge key carries its station,
 * so a move fades the old edge and draws a new one; paths are never morphed.
 */

import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import type { MapEdgeView } from '../../model/index.js'
import { useFrameState, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { useLeaving } from './leaving.js'

/** ms an edge takes to draw (the class stays 40 ms past the 420 ms animation, mockup) and to fade out. */
export const EDGE_DRAW_MS = 460
const EDGE_OUT_MS = 260

/** The path's length for the draw animation; 0 where the DOM has no SVG geometry (tests). */
function pathLength(el: SVGPathElement): number {
  const f = (el as { getTotalLength?: () => number }).getTotalLength
  if (typeof f !== 'function') return 0
  try { return f.call(el) } catch { return 0 }
}

export interface EdgeProps { edge: MapEdgeView; leaving: boolean; draw: boolean }

export const Edge = memo(function Edge({ edge, leaving, draw }: EdgeProps) {
  const ref = useRef<SVGPathElement>(null)
  // the draw timer's end is a gate job: it lands in the frame's one render (D.1)
  const [drawing, setDrawing] = useFrameState(useMotion().gate, draw)
  const first = useRef(edge.cls)
  useLayoutEffect(() => {
    if (!drawing) return
    const el = ref.current
    if (el) el.style.setProperty('--aidlc-len', String(pathLength(el)))
  }, [drawing])
  useEffect(() => {
    if (!drawing) return
    const t = setTimeout(() => { setDrawing(false) }, EDGE_DRAW_MS)
    return () => { clearTimeout(t) }
  }, [drawing])
  const cls = leaving ? cx('edge', edge.cls, 'out') : drawing ? cx('edge new', first.current) : cx('edge', edge.cls)
  return <path ref={ref} d={edge.d} className={cls} />
})

export interface EdgesProps {
  edges: readonly MapEdgeView[]
  /** The map's first drawing (or motion off): edges appear as they are, nothing draws itself. */
  instant: boolean
}

/** The edge group's paths (`#r-elines`): drawing on arrival only after the first paint, fading out on leave. */
export const Edges = memo(function Edges({ edges, instant }: EdgesProps) {
  const engine = useMotion()
  const live = engine.live() && !instant
  const list = useLeaving(edges, e => e.key, live, () => EDGE_OUT_MS)
  // a path draws itself only when it mounts while motion is live (its first appearance after the first drawing)
  return <>{list.map(p => <Edge key={p.key} edge={p.item} leaving={p.leaving} draw={live && !p.leaving} />)}</>
})
