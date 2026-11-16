/**
 * Rings (FINAL-DESIGN 6.1; mockup gateRingSVG, modRingSVG, groupRingSVG and `ring()`): the eight-gate
 * ring of a task (26 px in a lane, 16 px on a list line, 48 px on a map station), a module's
 * proportional ring and a group station's ring. The geometry is the model's (`model/geometry.ts`, ported
 * verbatim); these components only draw it, with the mockup's attributes, in the pane's token names.
 */

import { memo } from 'react'
import type { GateStatus } from '../../../contract/index.js'
import { gateRing, groupRing, modRing, type ModStats } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { paint } from './paint.js'

/** The running segment's pulse, as the mockup writes it inline (the keyframe is prefixed in the sheet). */
const RUN_PULSE = { animation: 'aidlc-pulse 1.6s ease-in-out infinite' } as const

/**
 * An off gate's segment (`skip`: off in this profile, five of eight with the Light preset): `idle` at 60 %
 * (FINAL-DESIGN 6.1 r2 and MASTER-PLAN A.8b; the geometry keeps the mockup's `line`, which at 60 % is
 * nearly invisible, and C.1 puts FINAL-DESIGN over the mockup). The 60 % is the geometry's stroke-opacity.
 */
const OFF_STROKE = paint('var(--idle)')

/** A segment's stroke in pane tokens. */
export function segmentStroke(status: GateStatus, stroke: string): string {
  return status === 'skip' ? OFF_STROKE : paint(stroke)
}

export interface GateRingSvgProps {
  statuses: readonly GateStatus[]
  size?: number
}

/**
 * The bare SVG (mockup gateRingSVG): eight segments with butt caps and a real gap, each `data-g` = its
 * gate index (the map tooltip highlights the hovered segment). Unknown is dashed, waiting is `wait-fill`
 * at 55 %, off is `idle` at 60 %, running pulses.
 */
export const GateRingSvg = memo(function GateRingSvg({ statuses, size = 48 }: GateRingSvgProps) {
  const ring = gateRing(statuses, size)
  return (
    <svg width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} aria-hidden="true">
      {ring.segments.map(s => (
        <path
          key={s.index}
          data-g={s.index}
          d={s.d}
          stroke={segmentStroke(s.status, s.stroke)}
          strokeWidth={s.strokeWidth}
          strokeDasharray={s.dash ?? undefined}
          strokeOpacity={s.opacity ?? undefined}
          fill="none"
          strokeLinecap="butt"
          className={s.pulse ? cx('ringrun') : undefined}
          style={s.pulse ? RUN_PULSE : undefined}
        />
      ))}
    </svg>
  )
})

/**
 * A task's ring in a fixed box (mockup `ring(t, size)`): `kd`, so it desaturates while the kit is down
 * (the gate results are the kit's).
 */
export const GateRing = memo(function GateRing({ statuses, size = 26 }: GateRingSvgProps) {
  return (
    <span className={cx('kd')} style={{ width: size, height: size, display: 'block', flex: 'none' }}>
      <GateRingSvg statuses={statuses} size={size} />
    </span>
  )
})

export interface ModRingProps {
  stats: Pick<ModStats, 'total' | 'verified' | 'active' | 'failed' | 'parked'>
  size?: number
}

/** A module's proportional ring on a hairline track (mockup modRingSVG): verified, in flight, retrying, parked. */
export const ModRingSvg = memo(function ModRingSvg({ stats, size = 48 }: ModRingProps) {
  const parts = modRing(stats, size)
  return (
    <svg width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} aria-hidden="true">
      {parts.map((p, i) => (p.kind === 'arc'
        ? <path key={i} d={p.d ?? ''} stroke={paint(p.stroke)} strokeWidth={p.strokeWidth} fill="none" />
        : <circle key={i} cx={p.cx} cy={p.cy} r={p.r} stroke={paint(p.stroke)} strokeWidth={p.strokeWidth} fill="none" />))}
    </svg>
  )
})

/** A module's ring in a fixed box (mockup lane header: no `kd`, the unit counts are the engine's, not the kit's). */
export const ModRing = memo(function ModRing({ stats, size = 26 }: ModRingProps) {
  return (
    <span style={{ width: size, height: size, display: 'block', flex: 'none' }}>
      <ModRingSvg stats={stats} size={size} />
    </span>
  )
})

/** A group station's ring (mockup groupRingSVG): green and 3 px for "complete", a hairline for "up next". */
export const GroupRingSvg = memo(function GroupRingSvg({ kind, size = 48 }: { kind: 'complete' | 'pending'; size?: number }) {
  const g = groupRing(kind, size)
  return (
    <svg width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} aria-hidden="true">
      <circle cx={g.cx} cy={g.cy} r={g.r} stroke={paint(g.stroke)} strokeWidth={g.strokeWidth} fill="none" />
    </svg>
  )
})
