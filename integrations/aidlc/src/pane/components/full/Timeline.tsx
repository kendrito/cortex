/**
 * The timeline view (FINAL-DESIGN 7; mockup renderTimeline): one 20 px lane per agent with a 150 px label
 * column (status dot and name of the lane's latest occupant), lane 0 the orchestrator; 6 px bars in the
 * state colour with the task number (or module) inside when the bar is wide enough; spawn and handoff
 * links drawn at the moment they happened; a dashed "now" line; the time axis and the footer line; a
 * hidden table for screen readers. The lanes and every bar come from the model (`view.timeline`, first-fit
 * lanes from the durable history), so a reload draws the same lanes.
 *
 * Bars grow on the 1 Hz clock with the sheet's 1 s linear width transition; nothing redraws per frame.
 * Runs longer than 30 minutes show the last 30 minutes and scroll sideways, pinned to "now" unless the
 * person scrolled back.
 *
 * Keyboard (13, defect P6-10): the bars are one group with one tab stop, as the map (the orchestrator's
 * latest bar until another bar was chosen). Left and Right move along a lane, Home and End to its first
 * and last bar, Up and Down to the nearest bar in time on the lane above or below; Enter or Space opens
 * the bar's agent, as a click does. A focused bar that folds away hands focus to the new tab stop; a
 * focused bar drawn again in another lane (a lane above it folded) keeps focus (rescue.ts).
 */

import { memo, useLayoutEffect, useRef, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { TIMELINE, segmentText, type TimelineSegment, type TimelineView } from '../../model/index.js'
import { useFrameState, useMotion } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { BAR_KEYS, barStop, nextBar, type BarKey } from './focus.js'
import { useFocusRescue } from './rescue.js'

/** px of the plot before it has been measured (mockup `clientWidth || 600`). */
const PLOT_W0 = 600
const LINKS_STYLE = { position: 'absolute', left: 0, top: 0, width: '100%' } as const
const LABEL_STYLE = { left: '50%', transform: 'translateX(-50%)' } as const
const NOW_LABEL = { left: '100%', transform: 'translateX(-100%)' } as const
const BAR_SEL = 'button[data-seg]'
const keyOfBar = (el: HTMLElement): string | undefined => el.dataset.seg

/** The grid width when the run is longer than the window: the plot is `factor` times the visible width. */
export function plotGridStyle(factor: number): CSSProperties | undefined {
  return factor > 1 ? { width: `calc(150px + (100% - 150px) * ${factor.toFixed(4)})` } : undefined
}

export interface TimelineProps {
  tl: TimelineView | null
  hidden: boolean
}

export const Timeline = memo(function Timeline({ tl, hidden }: TimelineProps) {
  const plotRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const axisRef = useRef<HTMLDivElement>(null)
  const lanesRef = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const gate = useMotion().gate
  const [plotW, setPlotW] = useFrameState(gate, PLOT_W0)
  // the bar that holds the one tab stop once the person chose one (click or arrow key); a key or click is
  // drawn in the next frame, as everything set from a DOM listener (D.1)
  const [focusKey, setFocusKey] = useFrameState<string | null>(gate, null)

  // the plot's width decides which bars print their label (measured, never read in render); the measure
  // when the view is drawn corrects its first paint at once (`now`), the ResizeObserver's wait for the
  // frame's one render (D.1)
  useLayoutEffect(() => {
    const el = plotRef.current
    if (!el) return
    const measure = (now: boolean): void => { const w = el.clientWidth; if (w > 0) setPlotW(p => (p === w ? p : w), now) }
    measure(true)
    const RO = (globalThis as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver
    if (!RO) return
    const ro = new RO(() => { measure(false) })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [hidden, setPlotW])

  // longer than the window: stay pinned to now unless the person scrolled back; the axis follows the scroll
  const factor = tl?.widthFactor ?? 1
  useLayoutEffect(() => {
    const s = scrollRef.current, ax = axisRef.current
    if (!s || !ax) return
    if (factor > 1 && pinned.current) s.scrollLeft = s.scrollWidth
    ax.style.transform = factor > 1 && s.scrollLeft ? `translateX(${String(-s.scrollLeft)}px)` : ''
  })
  const onScroll = (): void => {
    const s = scrollRef.current, ax = axisRef.current
    if (!s) return
    pinned.current = s.scrollLeft + s.clientWidth >= s.scrollWidth - 2
    if (ax) ax.style.transform = factor > 1 && s.scrollLeft ? `translateX(${String(-s.scrollLeft)}px)` : ''
  }

  const H = tl?.height ?? 0
  const lanes = tl?.lanes ?? []
  const segments = tl?.segments ?? NO_SEGMENTS
  const links = tl?.links ?? []

  /* ------------------------------------------------------------ roving focus over the bars */
  const stop = barStop(focusKey, segments)
  const rescue = useFocusRescue({
    box: lanesRef, sel: BAR_SEL, keyOf: keyOfBar, wanted: k => segments.some(x => x.key === k), stop, hidden,
    onRescue: k => { setFocusKey(k) },
  })
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const b = (e.target as Element).closest<HTMLElement>(BAR_SEL)
    const from = b?.dataset.seg
    if (!b || !from || !BAR_KEYS.includes(e.key)) return
    e.preventDefault()
    const next = nextBar(from, segments, e.key as BarKey)
    const el = next ? Array.from(lanesRef.current?.querySelectorAll<HTMLElement>(BAR_SEL) ?? []).find(x => x.dataset.seg === next) : undefined
    if (!next || !el) return
    setFocusKey(next)
    el.tabIndex = 0
    b.tabIndex = -1
    el.focus()
  }
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const k = (e.target as Element).closest<HTMLElement>(BAR_SEL)?.dataset.seg
    if (k) setFocusKey(k)
  }
  const onFocus = (e: FocusEvent<HTMLDivElement>): void => { rescue.track(e) }
  const onBlur = (e: FocusEvent<HTMLDivElement>): void => { rescue.untrack(e) }
  return (
    <div className={cx('tlv')} {...aid('r-tl')} hidden={hidden}>
      <div className={cx('tl-scroll')} {...aid('tl-scroll')} ref={scrollRef} onScroll={onScroll} data-window-drag-exclude="">
        <div className={cx('tl-grid')} style={plotGridStyle(factor)}>
          <div {...aid('tl-labels')}>
            {lanes.map(l => (
              <div key={l.folded ? 'folded' : l.agentId ?? 'orch'} className={cx('tl-lbl')}>
                <i className={cx('dot', l.tone)} /><span className={cx('tlname')}>{l.name}</span>
              </div>
            ))}
          </div>
          <div className={cx('tl-plot')} {...aid('tl-plot')} ref={plotRef}>
            <div {...aid('tl-lanes')} ref={lanesRef} role="group" aria-label={TIMELINE.barsLabel} onKeyDown={onKeyDown} onClick={onClick} onFocus={onFocus} onBlur={onBlur}>
              {lanes.map(l => (
                <div key={l.index} className={cx('tl-lane')}>
                  {segments.filter(s => s.lane === l.index).map(s => <Segment key={s.key} seg={s} plotW={plotW} tabStop={s.key === stop} />)}
                </div>
              ))}
            </div>
            <svg className={cx('tl-links')} {...aid('tl-links')} preserveAspectRatio="none" viewBox={`0 0 1000 ${String(H)}`} style={{ ...LINKS_STYLE, height: H }}>
              {links.map(l => <path key={l.key} className={cx(l.kind)} d={l.d} />)}
            </svg>
            <div {...aid('tl-dots')}>
              {links.filter(l => l.kind === 'handoff').map(l => <span key={l.key} className={cx('tl-dot')} style={{ left: `${l.x.toFixed(3)}%`, top: l.y }} />)}
            </div>
            <div className={cx('tl-now')} {...aid('tl-now')} style={tl ? { left: `${tl.nowX.toFixed(3)}%`, height: H } : undefined} />
          </div>
        </div>
      </div>
      <div className={cx('tl-axis')} style={factor > 1 ? { overflow: 'hidden' } : undefined}>
        <span />
        <div className={cx('ax')} {...aid('tl-axis')} ref={axisRef} style={factor > 1 ? { width: `${(factor * 100).toFixed(3)}%` } : undefined}>
          {tl?.ticks.map(t => <span key={t.label + String(t.x)} style={{ left: `${t.x.toFixed(2)}%` }}>{t.label}</span>)}
          {tl && <span style={NOW_LABEL}>{TL_NOW}</span>}
        </div>
      </div>
      <div className={cx('tl-foot')} {...aid('tl-foot')}>{tl?.foot}</div>
      <table className={cx('sr')} {...aid('tl-table')} aria-label={TABLE_LABEL}>
        {tl && (
          <>
            <caption>{TABLE_LABEL}</caption>
            <thead><tr>{TABLE_HEAD.map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{tl.table.map((r, i) => <tr key={i}><td>{r.agent}</td><td>{r.station}</td><td>{r.from}</td><td>{r.to}</td><td>{r.outcome}</td></tr>)}</tbody>
          </>
        )}
      </table>
    </div>
  )
})

const TL_NOW = TIMELINE.now
const NO_SEGMENTS: TimelineSegment[] = []
const TABLE_LABEL = TIMELINE.table.caption
const TABLE_HEAD = TIMELINE.table.head

/**
 * One bar (mockup renderTimeline segment): left and width in percent of the plot, the label when it fits.
 * Its button is the group's tab stop when `tabStop` (roving focus, the timeline's one stop).
 */
const Segment = memo(function Segment({ seg, plotW, tabStop }: { seg: TimelineSegment; plotW: number; tabStop: boolean }) {
  const pane = usePane()
  const target = seg.agentId ? `agent:${seg.agentId}` : 'orch'
  const text = segmentText(seg, seg.width / 100 * plotW)
  return (
    <div className={cx('tl-seg', seg.cls)} style={{ left: `${seg.left.toFixed(3)}%`, width: `${seg.width.toFixed(3)}%` }} title={seg.title}>
      <span style={LABEL_STYLE}>{text}</span>
      <button type="button" data-open={target} data-seg={seg.key} aria-label={seg.aria} tabIndex={tabStop ? 0 : -1} onClick={() => { pane.open(target) }} />
      {seg.failed && <i className={cx('x')} aria-hidden="true">×</i>}
    </div>
  )
})
