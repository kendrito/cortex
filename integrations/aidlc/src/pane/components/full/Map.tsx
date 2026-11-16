/**
 * The living map (FINAL-DESIGN 6, 5.11, 13; mockup renderMap, place, pulse, showTip, moveFocus and the
 * map's part of buildSkeleton): HTML node buttons over one SVG for the orbits, the glow and the edges,
 * the legend, the shared gate tooltip and the handoff pulses. The geometry and the seats are the model's
 * (`view.map`, a pure function of the map box, the station list and the seat table); this component
 * measures the box (one ResizeObserver, never in render), draws, and moves nodes with transforms only.
 *
 * - Only entering nodes travel: a node is placed where the model puts it; it moves again only when its
 *   own place changes (its own re-seat or a station glide). The first drawing of the map never animates.
 * - Leaving nodes fade where they are (360 ms, ghosts 150 ms, first), then go.
 * - Roving focus: one tab stop (the orchestrator until another node was chosen); arrow keys move to the
 *   nearest node in that direction, Home to the orchestrator; Enter or click selects (13). A focused node
 *   that leaves hands focus to the new tab stop in the same commit (11 item 9, rescue.ts).
 * - Tooltip: hovering or focusing a task station shows its eight gates; the hovered ring segment is
 *   highlighted; Escape closes it first (the pane sends HIDE_TIP_EVENT).
 * - Hidden (timeline view): the last drawing is kept as it is, so returning to the map moves nothing that
 *   did not move.
 */

import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { MAP, type MapNodeView, type MapView } from '../../model/index.js'
import { useFrameState, useMotion } from '../../motion/react.js'
import { aid, clsSel, cssVars, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Tooltip, tipPosition, type TooltipView } from '../shell/Tooltip.js'
import { Edges } from './Edges.js'
import { MOVE_KEYS, nextFocus, tabStop, type FocusBox, type MoveKey } from './focus.js'
import { useHandoffPulses } from './Handoff.js'
import { useLeaving } from './leaving.js'
import { Legend } from './Legend.js'
import { MapNode } from './MapNode.js'
import { useFocusRescue } from './rescue.js'

/** The pane root's event that asks the map to hide its tooltip (Escape, first step). Same name as the shell's `HIDE_TIP_EVENT`. */
export const HIDE_TIP = 'aidlc-hide-tip'
/** ms a node takes to leave (mockup: 360, a ghost 160). */
const NODE_OUT_MS = 360
const GHOST_OUT_MS = 160
/** Tooltip height used to place it before it has been measured once (eight rows and a title). */
const TIP_H0 = 196

const NODE_SEL = `button${clsSel('mn')}[data-key]`
const STATION_SEL = `button${clsSel('mn')}${clsSel('n-st')}`

export interface MapProps {
  map: MapView | null
  hidden: boolean
}

export const AgentMap = memo(function AgentMap({ map: mapIn, hidden }: MapProps) {
  const pane = usePane()
  const engine = useMotion()
  const gid = 'aidlc-g-run-' + useId().replace(/[^a-zA-Z0-9_-]/gu, '')
  const boxRef = useRef<HTMLDivElement>(null)
  const handRef = useRef<SVGGElement>(null)
  // hidden: keep the last drawing (nothing leaves, nothing enters)
  const lastMap = useRef<MapView | null>(null)
  const map = hidden ? lastMap.current : mapIn ?? lastMap.current
  const firstDraw = useRef(true)
  const instant = firstDraw.current || !engine.live()
  // interface state set from DOM listeners and effects goes through the pane's update gate (D.1: one
  // commit per frame); a click or a key is drawn in the next frame, as pane.setUi is
  const [focusKey, setFocusKey] = useFrameState(engine.gate, 'orch')
  const [tip, setTip] = useFrameState<{ key: string; hi: number } | null>(engine.gate, null)
  const tipH = useRef(TIP_H0)

  /* ------------------------------------------------------------ measure the box (ResizeObserver, never in render) */
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    // `now` only for the first measure: it corrects the first paint of the map (the model draws no map
    // while ui.mapBox is null); the ResizeObserver's measures wait for the frame's one render
    const measure = (now: boolean): void => {
      const w = el.clientWidth, h = el.clientHeight
      if (w > 0 && h > 0) pane.setUi(u => (u.mapBox && u.mapBox.w === w && u.mapBox.h === h ? {} : { mapBox: { w, h } }), now)
    }
    measure(true)
    const RO = (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!RO) return
    const ro = new RO(() => { measure(false) })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [pane])

  /* ------------------------------------------------------------ nodes: wanted, then leaving */
  const nodes = map?.nodes ?? []
  const prevKeys = useRef<Set<string>>(new Set())
  const list = useLeaving(nodes, n => n.key, !instant, n => (n.kind === 'ghost' ? GHOST_OUT_MS : NODE_OUT_MS))
  const centres = new Map<string, { x: number; y: number }>()
  for (const n of nodes) centres.set(n.key, n)
  const ghostsOut = [...prevKeys.current].some(k => k.startsWith('ghost:') && !centres.has(k))
  const wanted = new Set(nodes.filter(n => n.kind !== 'ghost').map(n => n.key))
  const stop = tabStop(focusKey, wanted)
  const originOf = (n: MapNodeView): { x: number; y: number } | null => {
    if (instant || prevKeys.current.has(n.key)) return null
    if (n.kind === 'agent') return centres.get(n.enterFrom) ?? centres.get('orch') ?? null
    if (n.kind === 'task' || n.kind === 'mod' || n.kind === 'group') return centres.get('orch') ?? null
    return null
  }
  useLayoutEffect(() => {
    prevKeys.current = new Set(nodes.map(n => n.key))
    if (map) { lastMap.current = map; firstDraw.current = false }
  })
  // a focused node that leaves (fades, or goes at once with motion off) hands focus to the new tab stop
  const rescue = useFocusRescue({
    box: boxRef, sel: NODE_SEL, keyOf: keyOfNode, wanted: k => wanted.has(k), stop, hidden,
    onRescue: k => { setFocusKey(k) },
  })

  /* ------------------------------------------------------------ handoff pulses (only while one travels) */
  useHandoffPulses(handRef, hidden ? null : mapIn?.pulses ?? null, engine)

  /* ------------------------------------------------------------ tooltip */
  const hideTip = useCallback(() => { setTip(t => (t === null ? t : null)) }, [setTip])
  useEffect(() => {
    const root = boxRef.current?.closest(clsSel('root'))
    if (!root) return
    root.addEventListener(HIDE_TIP, hideTip)
    return () => { root.removeEventListener(HIDE_TIP, hideTip) }
  }, [hideTip])
  useEffect(() => { if (hidden) hideTip() }, [hidden, hideTip])
  const tipNode = tip && !hidden ? nodes.find(n => n.key === tip.key) : undefined
  const tipView: TooltipView | null = tipNode && tipNode.kind === 'task' ? tipNode.tip : null
  const tipAt = tipView && tipNode && map ? tipPosition(tipNode, map.H, tipH.current) : null
  // the tip's real height corrects its place in this commit, on the element itself (no second render);
  // the next render computes the same place from tipH
  useLayoutEffect(() => {
    if (!tipView || !tipNode || !map) return
    const el = boxRef.current?.querySelector<HTMLElement>(`[data-aidlc-id="r-tip"]`)
    const h = el?.offsetHeight ?? 0
    if (!el || !(h > 0) || Math.abs(h - tipH.current) < 1) return
    tipH.current = h
    const at = tipPosition(tipNode, map.H, h)
    el.style.left = `${String(at.left)}px`
    el.style.top = `${String(at.top)}px`
  })
  const showTipFor = (el: Element | null, hi: number): void => {
    const st = el?.closest<HTMLElement>(STATION_SEL)
    const key = st?.dataset.key
    if (!st || !key || !boxRef.current?.contains(st)) { hideTip(); return }
    setTip(t => (t && t.key === key && t.hi === hi ? t : { key, hi }))
  }
  const onMouseOver = (e: MouseEvent<HTMLDivElement>): void => {
    const t = e.target as Element
    if (t.closest(STATION_SEL)) { const seg = t.closest('path[data-g]'); showTipFor(t, seg ? Number(seg.getAttribute('data-g')) : -1); return }
    if (!t.closest(clsSel('tip'))) hideTip()
  }
  const onFocus = (e: FocusEvent<HTMLDivElement>): void => { rescue.track(e); showTipFor(e.target as Element, -1) }
  const onBlur = (e: FocusEvent<HTMLDivElement>): void => { rescue.untrack(e); const r = e.relatedTarget as Node | null; if (!r || !boxRef.current?.contains(r)) hideTip() }

  /* ------------------------------------------------------------ select and roving focus */
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const n = (e.target as Element).closest<HTMLElement>(NODE_SEL)
    if (!n || n.classList.contains('aidlc-leave')) return
    const key = n.dataset.key!
    setFocusKey(key)
    hideTip()
    const sel = n.dataset.sel
    if (sel) pane.open(sel)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const n = (e.target as Element).closest<HTMLElement>(NODE_SEL)
    if (!n || !MOVE_KEYS.includes(e.key)) return
    e.preventDefault()
    const box = (el: HTMLElement): FocusBox => { const r = el.getBoundingClientRect(); return { key: el.dataset.key!, left: r.left, top: r.top, height: r.height } }
    const all = Array.from(boxRef.current?.querySelectorAll<HTMLElement>(NODE_SEL) ?? []).filter(el => !el.classList.contains('aidlc-leave'))
    const next = nextFocus(box(n), all.map(box), e.key as MoveKey)
    const el = next ? all.find(x => x.dataset.key === next) : undefined
    // Home on the orchestrator itself: it already holds focus and stays the tab stop
    if (!next || !el || el === n) return
    setFocusKey(next)
    el.tabIndex = 0
    n.tabIndex = -1
    el.focus()
  }

  return (
    <div
      ref={boxRef}
      className={cx('map')}
      {...aid('r-map')}
      hidden={hidden}
      style={map ? cssVars({ agw: `${String(map.agW)}px`, stw: `${String(map.stW)}px` }) : undefined}
      data-window-drag-exclude=""
      onMouseOver={onMouseOver}
      onMouseLeave={hideTip}
      onFocus={onFocus}
      onBlur={onBlur}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <div className={cx('map-in')} {...aid('r-mapin')} style={map ? { height: map.H } : undefined}>
        <svg className={cx('edges')} {...aid('r-edges')} height={map?.H}>
          <defs>
            <radialGradient id={gid}>
              <stop offset="0" stopColor="var(--aidlc-run)" stopOpacity=".13" />
              <stop offset="1" stopColor="var(--aidlc-run)" stopOpacity="0" />
            </radialGradient>
          </defs>
          <g {...aid('r-orbits')}>
            {map && (
              <>
                <circle className={cx('glow')} cx={map.cx} cy={map.cy} r={150} style={{ opacity: map.glow ? 1 : 0, fill: `url(#${gid})` }} />
                {map.orbits.map((o, i) => <ellipse key={i} className={cx('orbit')} cx={map.cx} cy={map.cy} rx={o.rx} ry={o.ry} />)}
              </>
            )}
          </g>
          <g {...aid('r-elines')}><Edges edges={map?.edges ?? NO_EDGES} instant={instant} /></g>
          <g {...aid('r-hand')} ref={handRef} />
        </svg>
        <div className={cx('nodes')} {...aid('r-nodes')} role="group" aria-label={map?.nodesLabel}>
          {list.map(p => {
            const from = p.leaving ? null : originOf(p.item)
            return <MapNode key={p.key} node={p.item} leaving={p.leaving} tabStop={p.key === stop} enterFrom={from} afterGhosts={ghostsOut && from !== null} />
          })}
        </div>
      </div>
      {map && <Legend legend={map.legend} />}
      <Tooltip tip={tipView} at={tipAt} hi={tip?.hi ?? -1} />
    </div>
  )
})

const NO_EDGES: MapView['edges'] = []
const keyOfNode = (el: HTMLElement): string | undefined => el.dataset.key

/** The hidden table of the agents on the map (13: a screen reader's way through the map). */
export const MapTable = memo(function MapTable({ table }: { table: MapView['table'] | null }) {
  return (
    <table className={cx('sr')} {...aid('r-maptable')} aria-label={MAP.table.caption}>
      {table && (
        <>
          <caption>{table.caption}</caption>
          <thead><tr>{table.head.map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
        </>
      )}
    </table>
  )
})
