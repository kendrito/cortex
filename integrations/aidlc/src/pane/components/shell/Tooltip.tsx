/**
 * The shared gate tooltip (FINAL-DESIGN 5.11; mockup showTip/hideTip): a station's eight gates, one line
 * each, the hovered ring segment highlighted. Shown on hover and focus of a task station, placed under it
 * (above it when it would leave the map), removed by Escape first. The map (A08c) owns where it is and
 * when it shows; this draws it.
 *
 * Hiding (mockup hideTip removes only `.on`): the leaving tip keeps its last rows, highlight and place
 * while it fades out over 150 ms, marked `aria-hidden` so its old rows are not read as current. Its rows
 * and place are dropped when the opacity transition ends (or after TIP_LEAVE_MS, if no transitionend
 * comes), in the pane's next render; at once when motion is off (reduced motion, a hidden pane, or a root
 * with `data-reduced`, where transitions are off and no transitionend fires). The emptied tip rests at the
 * map's top left with no box (`.tip{left:0;top:0}`, `.tip:empty`), so it never adds scroll. A new show
 * during the leave draws the new tip at its new place at once and cancels the pending clear. The pane's
 * Escape reads `.aidlc-tip.aidlc-on`, so a leaving tip is not "open". No per-frame work: one listener and
 * one timer per leave.
 */

import { memo, useLayoutEffect, useRef } from 'react'
import type { GateStatus } from '../../../contract/index.js'
import type { MotionEngine } from '../../motion/engine.js'
import { useFrameRender, useMotion } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'

export interface TooltipView {
  title: string
  rows: { status: GateStatus; id: string; text: string }[]
}

export interface TooltipProps {
  tip: TooltipView | null
  /** Top-left in the map's coordinates (px). */
  at: { left: number; top: number } | null
  /** Index of the highlighted row (the hovered ring segment), or -1. */
  hi: number
}

/** The fallback for a leave whose transitionend does not come: the 150 ms fade (styles/full.ts `.tip`) plus a margin. */
export const TIP_LEAVE_MS = 250

/** Where the tip goes: 20 px left of the station centre and 32 px under it, or above when it would pass the map's bottom. */
export function tipPosition(station: { x: number; y: number }, mapHeight: number, tipHeight: number): { left: number; top: number } {
  const below = station.y + 32
  return { left: Math.round(station.x - 20), top: below + 220 > mapHeight ? Math.round(station.y - 32 - tipHeight) : Math.round(below) }
}

interface Drawn { tip: TooltipView; at: { left: number; top: number }; hi: number }

/** The tip fades out now: motion is on and no root above it has transitions off. */
function fades(engine: MotionEngine, el: HTMLElement | null): boolean {
  return engine.live() && !(el?.closest('[data-reduced]'))
}

export const Tooltip = memo(function Tooltip({ tip, at, hi }: TooltipProps) {
  const engine = useMotion()
  // the leaving tip clears in the pane's next render (never a commit of its own)
  const repaint = useFrameRender(engine.gate)
  const ref = useRef<HTMLDivElement>(null)
  const last = useRef<Drawn | null>(null)
  const on = tip !== null && at !== null
  if (on) last.current = { tip, at, hi }
  else if (last.current !== null && !fades(engine, ref.current)) last.current = null
  const drawn = last.current
  const leaving = !on && drawn !== null
  useLayoutEffect(() => {
    if (!leaving) return undefined
    const el = ref.current
    const done = (): void => {
      if (last.current !== drawn) return
      last.current = null
      repaint()
    }
    if (!el) { done(); return undefined }
    const onEnd = (e: Event): void => { if (e.target === el && (e as TransitionEvent).propertyName === 'opacity') done() }
    el.addEventListener('transitionend', onEnd)
    const timer = setTimeout(done, TIP_LEAVE_MS)
    return () => { el.removeEventListener('transitionend', onEnd); clearTimeout(timer) }
  }, [leaving, drawn, repaint])
  return (
    <div ref={ref} className={cx('tip', on && 'on')} {...aid('r-tip')} role="tooltip" aria-hidden={leaving ? 'true' : undefined} style={drawn ? { left: drawn.at.left, top: drawn.at.top } : undefined}>
      {drawn && (
        <>
          <div className={cx('th')}>{drawn.tip.title}</div>
          {drawn.tip.rows.map((r, i) => (
            <div key={r.id} className={cx('tl', i === drawn.hi && 'hi')}><span className={cx('gm', r.status)} /><b>{r.id}</b><span>{r.text}</span></div>
          ))}
        </>
      )}
    </div>
  )
})
