/**
 * Pure decisions of the full-screen layout that the components run and the tests call directly:
 * roving focus on the map (mockup moveFocus, FINAL-DESIGN 13) and over the timeline bars, the plan
 * column's scroll to a selected group (6.1), the plan's "Why this order" prose (5.9: plain text of the
 * plan's overview), and the view remembered per session (7).
 */

export type MoveKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Home'
export const MOVE_KEYS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home']

/** A focusable map node as drawn: its key and its box (viewport px). */
export interface FocusBox { key: string; left: number; top: number; height: number }

const DIR: Readonly<Record<Exclude<MoveKey, 'Home'>, readonly [number, number]>> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
}

/**
 * The node an arrow key moves to (mockup moveFocus): measured from 14 px into each node's left edge and
 * its vertical middle, the nearest node ahead in that direction (more than 4 px ahead), with sideways
 * distance weighted 2.2 times. Home goes to the orchestrator. Null when nothing lies that way.
 */
export function nextFocus(from: FocusBox, nodes: readonly FocusBox[], key: MoveKey): string | null {
  if (key === 'Home') return 'orch'
  const [dx, dy] = DIR[key]
  const mx = from.left + 14, my = from.top + from.height / 2
  let best: string | null = null, bd = Infinity
  for (const n of nodes) {
    if (n.key === from.key) continue
    const x = n.left + 14 - mx, y = n.top + n.height / 2 - my
    const along = x * dx + y * dy
    if (along <= 4) continue
    const across = Math.abs(x * dy) + Math.abs(y * dx)
    const d = along + across * 2.2
    if (d < bd) { bd = d; best = n.key }
  }
  return best
}

/**
 * The scroll position that brings a row into its scrolling box by the least movement (the 'nearest'
 * rule of scrollIntoView, inside that box only, so nothing around the column scrolls): null when the row
 * is already in full view. A row taller than the box aligns its top. Boxes are viewport rects.
 */
export function nearestScrollTop(box: { top: number; bottom: number }, row: { top: number; bottom: number }, scrollTop: number): number | null {
  if (row.top < box.top) return Math.max(0, scrollTop + row.top - box.top)
  if (row.bottom > box.bottom) return scrollTop + Math.min(row.bottom - box.bottom, row.top - box.top)
  return null
}

/** The key that holds the map's one tab stop: the remembered one while that node is on the map, else the orchestrator. */
export function tabStop(focusKey: string, keys: ReadonlySet<string>): string {
  return keys.has(focusKey) ? focusKey : 'orch'
}

/* ------------------------------------------------------------ timeline bars (roving focus, P6-10) */

export type BarKey = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End'
export const BAR_KEYS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']

/** A timeline bar as the model places it: its key, its lane and its span in percent of the plot. */
export interface BarBox { key: string; lane: number; left: number; width: number }

/** The bars of one lane, earliest first (ties by key, so the order never depends on input order). */
function laneBars(bars: readonly BarBox[], lane: number): BarBox[] {
  return bars.filter(b => b.lane === lane).sort((a, b) => a.left - b.left || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The bar a key moves to in the timeline (one tab stop over the bars, as the map's roving focus):
 * Left and Right go to the previous and next bar of the same lane, Home and End to its first and last;
 * Up and Down go to the nearest lane that way that has bars, to the bar closest in time to the middle of
 * this one (a bar that spans that moment wins; on a tie the later one). Null when nothing lies that way.
 */
export function nextBar(fromKey: string, bars: readonly BarBox[], key: BarKey): string | null {
  const from = bars.find(b => b.key === fromKey)
  if (!from) return null
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const dir = key === 'ArrowUp' ? -1 : 1
    let lane: number | null = null
    for (const b of bars) {
      const d = (b.lane - from.lane) * dir
      if (d > 0 && (lane === null || d < (lane - from.lane) * dir)) lane = b.lane
    }
    if (lane === null) return null
    const mid = from.left + from.width / 2
    let best: BarBox | null = null, bd = Infinity
    for (const b of laneBars(bars, lane)) {
      const d = mid < b.left ? b.left - mid : mid > b.left + b.width ? mid - b.left - b.width : 0
      if (d <= bd) { bd = d; best = b }
    }
    return best?.key ?? null
  }
  const row = laneBars(bars, from.lane)
  const i = row.findIndex(b => b.key === from.key)
  const j = key === 'Home' ? 0 : key === 'End' ? row.length - 1 : key === 'ArrowLeft' ? i - 1 : i + 1
  const to = row[j]
  return to && to.key !== from.key ? to.key : null
}

/**
 * The key that holds the timeline's one tab stop: the remembered bar while it is drawn, else the
 * orchestrator's latest bar (lane 0, as the map starts at the orchestrator), else the first bar; null
 * when there is no bar.
 */
export function barStop(focusKey: string | null, bars: readonly BarBox[]): string | null {
  if (focusKey !== null && bars.some(b => b.key === focusKey)) return focusKey
  let orch: BarBox | null = null
  for (const b of bars) if (b.lane === 0 && (!orch || b.left >= orch.left)) orch = b
  return (orch ?? bars[0])?.key ?? null
}

const OVERVIEW = /^(overview|why|why this order|ordering|order|approach|summary|rationale|context)\b/iu

/** Markdown to one line of plain text: links, emphasis, code marks and quote marks removed. */
export function plainText(md: string): string {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]*)`/gu, '$1')
    .replace(/(\*\*|__)(.+?)\1/gu, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/gu, '$1$2')
    .replace(/^\s{0,3}>\s?/gmu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * The plan's overview prose (5.9 "Why this order", lazy, plain text): the paragraphs under the first
 * heading named like an overview ("Overview", "Why", "Approach", ...), else the first prose paragraph
 * after the title. Lists, tables, code blocks and headings are not prose. Never shortened.
 */
export function overviewText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n')
  const heads: number[] = []
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!
    if (/^\s*(```|~~~)/u.test(l)) fence = !fence
    if (!fence && /^#{1,6}\s/u.test(l)) heads.push(i)
  }
  const named = heads.find(i => OVERVIEW.test(lines[i]!.replace(/^#{1,6}\s+/u, '').trim()))
  const start = named !== undefined ? named + 1 : (heads[0] !== undefined ? heads[0] + 1 : 0)
  const out: string[] = []
  let para: string[] = []
  fence = false
  const flush = (): void => { if (para.length) { out.push(plainText(para.join(' '))); para = [] } }
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!
    if (/^\s*(```|~~~)/u.test(l)) { flush(); fence = !fence; continue }
    if (fence) continue
    if (/^#{1,6}\s/u.test(l)) { if (out.length || para.length) break; continue }
    if (/^\s*$/u.test(l)) { flush(); if (named === undefined && out.length) break; continue }
    if (/^\s*([-*+]\s|\d+[.)]\s|\|)/u.test(l)) { flush(); if (named === undefined && out.length) break; continue }
    para.push(l.trim())
  }
  flush()
  return out.filter(Boolean).join(' ')
}

/** sessionStorage key of the remembered Map or Timeline view (FINAL-DESIGN 7: remembered per session). */
export function viewKey(sessionId: string): string {
  return `aidlc-view:${sessionId}`
}

/** A stored view value, or null when it is not one. */
export function parseView(v: string | null): 'map' | 'timeline' | null {
  return v === 'map' || v === 'timeline' ? v : null
}
