/**
 * The gate list of a task (FINAL-DESIGN 5.6 item 1, 5.8; mockup taskDetailHTML `gl`): one row per gate
 * that has run, is running or needs the person (all eight in the inspector): state dot, gate id, name
 * with "hard" or "soft" (nothing for a gate that is off in the profile: its word says "Off in this profile"
 * and its dot is the faint outline at 60 %), the state word and time. Under a failed or warned gate its top finding with the
 * location on a 2 px rule (at most three lines), and "2 more findings", which loads the rest lazily from
 * `/api/aidlc/task` (the snapshot carries only the top finding per gate). Under a retried gate one history
 * line per earlier attempt. While the kit is down or the check is stale the times are drawn in `ink-3`.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { GateKey } from '../../../contract/index.js'
import { LANE_TEXT, findingText, type GateRowView } from '../../model/index.js'
import { useFrameState, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'

export interface GateListProps {
  taskId: number
  label: string
  gates: readonly GateRowView[]
  staleTimes: boolean
}

/**
 * The extra findings of one gate, keyed by a stamp of the check they were loaded under (top finding, state
 * word with its time, the "n more findings" count and the attempt history: a new check drops them and offers
 * the link again, even when it keeps the same top and lands in the same minute) and by the request that
 * loads them: an answer writes only while its own request is still the gate's entry, so a late answer for an
 * older check never overwrites or deletes a newer load. An entry whose check is no longer drawn is dropped
 * when the gates change, so a row that later returns to that stamp never shows the old extras again.
 */
interface Loaded { stamp: string; req: number; state: 'loading' | 'done'; rest: string[] }

/**
 * The stamp of a gate row's check (see Loaded). The word carries only a minute clock, so the attempt history
 * (it grows with every attempt; each line carries its own time and message) tells a retry in the same minute
 * from the check before it.
 */
function stampOf(g: GateRowView): string {
  return [g.finding?.text ?? '', g.word, g.moreFindings ?? '', ...g.history].join('\u0000')
}

/** The stamp of the check a row draws, or null when it draws no finding (no link, nothing to load). */
function drawnStampOf(g: GateRowView | undefined): string | null {
  return g && g.finding ? stampOf(g) : null
}

export const GateList = memo(function GateList({ taskId, label, gates, staleTimes }: GateListProps) {
  const pane = usePane()
  // through the pane's update gate (D.1): an answer arriving outside a React event is drawn with the rest of
  // its frame, not as a second commit (requests/A08a.md item 16). Updaters run at once on the newest value.
  const [loaded, setLoaded] = useFrameState<ReadonlyMap<GateKey, Loaded>>(useMotion().gate, () => new Map())
  const alive = useRef(true)
  /** The newest request per gate (a failure is toasted only for it). */
  const latest = useRef(new Map<GateKey, number>())
  const seq = useRef(0)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  /** The rows as last committed: a failure is toasted only while its check is still the one drawn. */
  const drawn = useRef(gates)
  useLayoutEffect(() => { drawn.current = gates }, [gates])
  // drop extras (or a load) whose check is no longer drawn; sets state only when something is dropped (D.1)
  useEffect(() => {
    if (loaded.size === 0) return
    let stale = false
    for (const [k, e] of loaded) if (drawnStampOf(gates.find(x => x.key === k)) !== e.stamp) { stale = true; break }
    if (!stale) return
    setLoaded(m => {
      let n: Map<GateKey, Loaded> | null = null
      for (const [k, e] of m) {
        if (drawnStampOf(gates.find(x => x.key === k)) !== e.stamp) { n ??= new Map(m); n.delete(k) }
      }
      return n ?? m
    })
  }, [gates, loaded, setLoaded])

  const loadMore = useCallback((g: GateRowView) => {
    const top = g.finding?.text ?? ''
    const stamp = stampOf(g)
    const req = ++seq.current
    latest.current.set(g.key, req)
    const mine = (m: ReadonlyMap<GateKey, Loaded>): boolean => { const e = m.get(g.key); return e !== undefined && e.stamp === stamp && e.req === req }
    setLoaded(m => new Map(m).set(g.key, { stamp, req, state: 'loading', rest: [] }))
    pane.actions.fetchTask(taskId).then(detail => {
      if (!alive.current) return
      const all = detail.findings.filter(f => f.gate === g.key).map(f => findingText(f))
      // the top finding is already drawn; the rest follow in the kit's order. When the drawn top is not in
      // the answer it came from another check, so every fetched finding is shown (none is silently lost).
      const i = all.indexOf(top)
      const rest = i >= 0 ? all.filter((_, j) => j !== i) : all
      setLoaded(m => (mine(m) ? new Map(m).set(g.key, { stamp, req, state: 'done', rest }) : m))
    }, () => {
      if (!alive.current) return
      setLoaded(m => { if (!mine(m)) return m; const n = new Map(m); n.delete(g.key); return n })
      // toast only for the newest request, and only while its check is still the one drawn
      if (latest.current.get(g.key) === req && drawnStampOf(drawn.current.find(x => x.key === g.key)) === stamp) pane.toast(LANE_TEXT.findingsFailed)
    })
  }, [pane, taskId, setLoaded])

  /**
   * Focus survives the load (FINAL-DESIGN 13): when a load the person started ends and its link, which
   * still held focus as it unmounted, is gone, focus moves to the first finding it drew (it answers the
   * person's own action, so it is not an automatic focus move on a data change). Runs after every commit but
   * does work only when a focused link has just unmounted.
   */
  const refocus = useRef<GateKey | null>(null)
  const targets = useRef(new Map<GateKey, HTMLElement>())
  useLayoutEffect(() => {
    const k = refocus.current
    if (k === null) return
    refocus.current = null
    const el = targets.current.get(k)
    if (loaded.get(k)?.state !== 'done' || !el) return
    const active = el.ownerDocument.activeElement
    if (active && active !== el.ownerDocument.body) return
    el.focus({ preventScroll: true })
  })

  return (
    <ul className={cx('gl kd', staleTimes && 'stale-times')} aria-label={label}>
      {gates.map(g => {
        const extra = loaded.get(g.key)
        const current = extra && g.finding && extra.stamp === stampOf(g) ? extra : null
        const rest = current?.state === 'done' ? current.rest : null
        const tone = g.finding?.tone === 'warn' ? 'warn' : null
        // the element focus moves to when a focused link's load ends: the first new finding, or the top one
        // when the answer held nothing more
        const target = (el: HTMLElement | null): void => { if (el) targets.current.set(g.key, el); else targets.current.delete(g.key) }
        const topIsTarget = rest !== null && rest.length === 0
        return (
          <li key={g.key} className={cx('gr')} aria-label={g.aria}>
            <span className={cx('gm', g.status)} />
            <span className={cx('gid')}>{g.id}</span>
            <span className={cx('gn')}>{g.name}{g.mode !== 'off' && <> <em>{LANE_TEXT.mode(g.mode === 'hard')}</em></>}</span>
            <span className={cx('gs', g.status)}>{g.word}</span>
            {g.finding && <span className={cx('gf', tone)} tabIndex={topIsTarget ? -1 : undefined} ref={topIsTarget ? target : undefined}>{g.finding.text}</span>}
            {rest?.map((t, i) => <span key={i} className={cx('gf', tone)} tabIndex={i === 0 ? -1 : undefined} ref={i === 0 ? target : undefined}>{t}</span>)}
            {g.moreFindings && rest === null && (
              <MoreLink
                loading={current?.state === 'loading'}
                text={g.moreFindings}
                label={LANE_TEXT.findingsLabel(g.moreFindings, g.name)}
                onLoad={() => { loadMore(g) }}
                onGone={() => { refocus.current = g.key }}
              />
            )}
            {g.history.map((h, i) => <span key={i} className={cx('gh')}>{h}</span>)}
          </li>
        )
      })}
    </ul>
  )
})

interface MoreLinkProps {
  loading: boolean
  text: string
  label: string
  onLoad: () => void
  /** Called as the link unmounts while it still holds focus (the element is still in the document then). */
  onGone: () => void
}

/**
 * "2 more findings". While its load runs it says so and is `aria-disabled` (clicks are ignored), not
 * `disabled`: a disabled button drops focus to the body, so it keeps focus and still has it when a failure
 * offers the link again.
 */
function MoreLink({ loading, text, label, onLoad, onGone }: MoreLinkProps) {
  const btn = useRef<HTMLButtonElement>(null)
  const gone = useRef(onGone)
  useLayoutEffect(() => { gone.current = onGone })
  useLayoutEffect(() => {
    const b = btn.current
    // a layout cleanup of a removed component runs before its elements leave the document
    return () => { if (b && b.ownerDocument.activeElement === b) gone.current() }
  }, [])
  return (
    <span className={cx('gh')}>
      <button
        ref={btn}
        type="button"
        className={cx('link')}
        style={loading ? { fontSize: 11.5, cursor: 'default' } : { fontSize: 11.5 }}
        data-act="morefindings"
        aria-disabled={loading ? 'true' : undefined}
        aria-label={label}
        onClick={() => { if (!loading) onLoad() }}
      >
        {loading ? LANE_TEXT.findingsLoading : text}
      </button>
    </span>
  )
}
