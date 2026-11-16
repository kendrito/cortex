/**
 * Ring, arc and edge geometry (ported verbatim from the mockup's polar, arc, curve, gateRingSVG,
 * modRingSVG and groupRingSVG). The functions return data, not markup: path strings and the
 * attributes each segment needs, so a component draws exactly the mockup's SVG.
 */

import type { GateStatus } from '../../contract/index.js'

export function polar(cx: number, cy: number, r: number, a: number): [number, number] {
  const t = a * Math.PI / 180
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)]
}

/** An SVG arc path from angle a0 to a1 (degrees, clockwise from 3 o'clock). */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r, a0)
  const [x1, y1] = polar(cx, cy, r, a1)
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${String(r)} ${String(r)} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
}

/** Cubic edge with horizontal tangents (6.4). */
export function curve(x0: number, y0: number, x1: number, y1: number): string {
  const mx = (x0 + x1) / 2
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} C${mx.toFixed(1)} ${y0.toFixed(1)}, ${mx.toFixed(1)} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`
}

/** The edge from the orchestrator to a staff agent stacked under it. */
export function staffEdge(cx: number, cy: number, x: number, y: number): string {
  return `M${String(cx - 29)} ${String(cy)} C${String(cx - 60)} ${String(cy)}, ${String(x - 40)} ${String(y)}, ${String(x - 14)} ${String(y)}`
}

/** The dotted handoff arc between two agent nodes (6.4): control point 80 px left of the agent column. */
export function handoffArc(a: { x: number; y: number }, b: { x: number; y: number }): string {
  return `M${String(a.x - 14)} ${String(a.y)} Q${String(Math.min(a.x, b.x) - 80)} ${String((a.y + b.y) / 2)} ${String(b.x - 14)} ${String(b.y)}`
}

/**
 * Ring colours by gate state, as CSS variables (mockup GCOL). `unknown` is the mark token: the
 * unmixed tertiary value the rail, the gate mark and the pip draw their dashed unknown outline in
 * (`--ink-3` itself is the text form, mixed darker for contrast).
 */
export const GATE_COLOUR: Readonly<Record<GateStatus, string>> = {
  pass: 'var(--ok)', warn: 'var(--wait-fill)', fail: 'var(--bad)', running: 'var(--run)', waiting: 'var(--wait-fill)',
  skip: 'var(--line)', unknown: 'var(--ink-3-mark)', pending: 'var(--idle-mark)',
}

export interface RingSegment {
  index: number
  d: string
  status: GateStatus
  stroke: string
  strokeWidth: number
  dash: string | null          // stroke-dasharray for unknown
  opacity: number | null       // stroke-opacity for waiting and skip
  pulse: boolean               // running: the opacity pulse (1.6 s)
}

export interface Ring { size: number; segments: RingSegment[] }

/**
 * Eight countable gates (6.1 r1): butt caps, a real gap (10 deg at 40 px and up, 14 deg from 20 px,
 * 20 deg below), every segment the same width.
 */
export function gateRing(statuses: readonly GateStatus[], size = 48): Ring {
  const sw = size < 20 ? 2.4 : 3
  const c = size / 2
  const rr = size / 2 - sw / 2 - 2
  const gap = size >= 40 ? 10 : size >= 20 ? 14 : 20
  const segments: RingSegment[] = []
  for (let i = 0; i < 8; i++) {
    const st: GateStatus = statuses[i] ?? 'pending'
    const a0 = -90 + i * 45 + gap / 2
    const a1 = -90 + (i + 1) * 45 - gap / 2
    segments.push({
      index: i, d: arc(c, c, rr, a0, a1), status: st, stroke: GATE_COLOUR[st] ?? 'var(--idle-mark)', strokeWidth: sw,
      dash: st === 'unknown' ? (size < 20 ? '1.2 1.2' : '2 1.6') : null,
      opacity: st === 'waiting' ? 0.55 : st === 'skip' ? 0.6 : null,
      pulse: st === 'running',
    })
  }
  return { size, segments }
}

export interface ModRingPart { kind: 'track' | 'full' | 'arc'; stat: 'base' | 'verified' | 'active' | 'failed' | 'parked'; d: string | null; stroke: string; strokeWidth: number; cx: number; cy: number; r: number }

/** A module's proportional ring (6.1): verified, in flight, mismatch, parked, on a hairline track. */
export function modRing(stats: { total: number; verified: number; active: number; failed: number; parked: number }, size = 48): ModRingPart[] {
  const cc = size / 2
  const rr = size / 2 - 3.5
  const out: ModRingPart[] = [{ kind: 'track', stat: 'base', d: null, stroke: 'var(--line-2)', strokeWidth: 1.5, cx: cc, cy: cc, r: rr }]
  if (stats.total <= 0) return out
  let a = -90
  const parts: [ModRingPart['stat'], string][] = [['verified', 'var(--ok)'], ['active', 'var(--run)'], ['failed', 'var(--bad)'], ['parked', 'var(--wait-fill)']]
  for (const [k, col] of parts) {
    const v = stats[k as 'verified' | 'active' | 'failed' | 'parked']
    if (!v) continue
    const sweep = v / stats.total * 360
    if (sweep >= 359.9) out.push({ kind: 'full', stat: k, d: null, stroke: col, strokeWidth: 3, cx: cc, cy: cc, r: rr })
    else out.push({ kind: 'arc', stat: k, d: arc(cc, cc, rr, a, a + sweep), stroke: col, strokeWidth: k === 'parked' ? 2 : 3, cx: cc, cy: cc, r: rr })
    a += sweep
  }
  return out
}

/** A group station's ring: green and 3 px for "complete", a hairline for "up next". */
export function groupRing(kind: 'complete' | 'pending', size = 48): { cx: number; cy: number; r: number; stroke: string; strokeWidth: number } {
  const cc = size / 2
  return { cx: cc, cy: cc, r: size / 2 - 3.5, stroke: kind === 'complete' ? 'var(--ok)' : 'var(--line-2)', strokeWidth: kind === 'complete' ? 3 : 1.5 }
}

/** Top-left translate of a map node from its centre (mockup place); the orchestrator needs its own width. */
export const NODE_H = { st: 52, group: 52, ag: 32, chip: 24 } as const
export function nodeOrigin(kind: 'orch' | 'st' | 'group' | 'ghost' | 'chip' | 'ag', x: number, y: number, width = 0): { x: number; y: number } {
  if (kind === 'orch') return { x: Math.round(x - width / 2), y: Math.round(y - 29) }
  if (kind === 'st' || kind === 'group' || kind === 'ghost') return { x: Math.round(x - 26), y: Math.round(y - NODE_H.st / 2) }
  if (kind === 'chip') return { x: Math.round(x - 14), y: Math.round(y - 12) }
  return { x: Math.round(x - 14), y: Math.round(y - NODE_H.ag / 2) }
}

/** Glide duration on the shared clock: max(base, 2.6 ms per px), capped at 2.2 s (10 r2, r3 rule 7). */
export function glideMs(distance: number, base: number): number {
  return Math.min(2200, Math.max(base, Math.abs(distance) * 2.6))
}
