/**
 * The plan column (FINAL-DESIGN 5.9; mockup leftHTML): "Plan" with the plan file (once it exists) and the
 * "Why this order" disclosure, milestone groups with their task rows, "Requirements" with coverage, and
 * "Health"; in a campaign, "Campaign" (the campaign block, A08d's region), "Parked" (A08d's `ParkedBody`)
 * and "Health". Selecting a group station on the map scrolls the column to that group's first task. Before
 * the plan exists: "Tasks appear here once the plan is written."
 *
 * One motion column (10 r3, r4): task rows grow in from zero height as the planner writes them, so
 * "Requirements" and "Health" are pushed down by layout instead of jumping; a row or section that leaves
 * folds out where it was. Rows are memoised on their own slice. A unit name or a parked reason wraps, never
 * cut. The overview prose is fetched when the disclosure is first opened (lazy, plain text).
 *
 * No block in this column changes height except through its column's settle (A09 round 2 jump probe:
 * Health must never move in one frame): every keyed list uses `useFreshPresence` (leaving.ts), so a section
 * or row wanted again while its old copy folds is drawn new instead of growing back with stale content (the
 * mockup's morph never matches a folding node), with its presence key as its `data-flip` too (`L:t:45~1`), so
 * the column's settle grows it from 0 instead of drawing it at once as a full-height replacement of the old
 * copy; each section heading carries its own motion key (the section's key plus `-h`), so a
 * heading that changes height glides by itself and a section never becomes a moving block whose rows could
 * leave inside it; and "Reading the plan" replaces the sections by folding them out (mockup morph), not by
 * dropping them. A leaving row or section draws only from the item captured when it was last wanted, never
 * from current props (an empty sentence the model has just cleared would draw a 0 px row whose fold ends at
 * once). A width change outside a commit (the column's scrollbar appears as rows grow past its height, the
 * content loses 6 px and a requirement title wraps again) is settled from what was painted (width.ts), so
 * a row that wraps again glides and a growing row lands where it is; and every commit is snapshotted and
 * settled with the column held at the width that was painted (`WidthPin`), because rows just added stand
 * at full height for the settle's one measuring layout and can bring the scrollbar for that layout. That
 * scrollbar is sticky (the browser keeps it into the next layout and drops it only if the content fits at
 * the narrower width), so the hold ends with a layout read while still pinned, and a width that is then
 * really different, or that changes in a frame as rows grow past the column's height, is settled at once
 * (in the commit, or in that frame after the motion steps), never a frame late. Cost: two more layouts per
 * commit of this column with motion live and one width read per frame while motion is in flight; nothing
 * while idle (width.ts has the detail).
 *
 * The parked section bleeds to the column's own padding, 14 px (A08d's `PARKED_PLAN_SECTION`, rows inset by
 * `PARKED_PLAN_INSET`), not the mockup's 16 px, which made the column 2 px wider than its box and drew a
 * horizontal scrollbar (live L8 and L11); rows and heading sit where the mockup draws them. A control that
 * folds out is out of the Tab order while it folds (the "Why this order" summary too).
 */

import { Fragment, memo, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import { EMPTY, PLAN, type MilestoneGroupView, type PlanColumnView, type RequirementRowView } from '../../model/index.js'
import { FOLDING } from '../../motion/engine.js'
import { MotionColumn, useFrameState, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Icon } from '../shell/Icon.js'
import { PARKED_PLAN_INSET, PARKED_PLAN_SECTION, ParkedBody } from '../campaign/index.js'
import { nearestScrollTop, overviewText } from './focus.js'
import { useFreshPresence } from './leaving.js'
import { PlanRow, ReqRow } from './parts.js'
import { useWidthSettle, WidthPin } from './width.js'

const MUTED_LINE = { fontSize: 12.5, padding: '0 6px' } as const
const MUTED_LINE_6 = { fontSize: 12.5, padding: '0 6px 6px' } as const
const PLAN_FILE = { fontWeight: 400, fontSize: 11.5 } as const
const LEFT_SEL = '[data-aidlc-id="r-left"]'

export interface PlanColumnProps {
  plan: PlanColumnView
  /** The campaign block for the plan column (A08d's `Campaign` region with `inPlan`), when a campaign runs. */
  campaign?: ReactNode
  /**
   * A group station was selected (FINAL-DESIGN 6.1 "Selecting it scrolls the plan column to that group"):
   * the selection's key and the first task of the group. When the key changes, the column scrolls that
   * task's row into view ('nearest'), unless the column is hidden (`revealOn` false: the drawer is closed).
   */
  revealKey?: string | null
  revealTask?: number | null
  revealOn?: boolean
}

interface Item { key: string; draw: (leaving: boolean, pkey: string) => ReactNode }

export const PlanColumn = memo(function PlanColumn({ plan, campaign, revealKey = null, revealTask = null, revealOn = true }: PlanColumnProps) {
  const engine = useMotion()
  const col = useRef<HTMLElement | null>(null)
  const reveal = useRef({ task: revealTask, on: revealOn })
  reveal.current = { task: revealTask, on: revealOn }
  // scroll the plan column to a selected group's first task, once per selection (never while it is hidden)
  useLayoutEffect(() => {
    const { task, on } = reveal.current
    if (revealKey === null || task === null || !on) return
    const box = col.current?.closest<HTMLElement>(LEFT_SEL)
    // the live row of that task: drawn at its base key or at a later generation (`L:t:<id>~1`), never a copy
    // that folds (a bare prefix `L:t:<id>` would also match `L:t:<id>0`)
    const id = String(task)
    const rows = col.current?.querySelectorAll<HTMLElement>(`[data-flip="L:t:${id}"], [data-flip^="L:t:${id}~"]`)
    const row = rows ? Array.from(rows).find(el => !el.classList.contains(FOLDING)) : undefined
    if (!box || !row) return
    const top = nearestScrollTop(box.getBoundingClientRect(), row.getBoundingClientRect(), box.scrollTop)
    if (top === null) return
    if (typeof box.scrollTo === 'function') box.scrollTo({ top, behavior: engine.reduced() ? 'auto' : 'smooth' })
    else box.scrollTop = top
  }, [revealKey, engine])
  const items: Item[] = []
  if (!plan.loading) {
    if (plan.campaign) {
      items.push({ key: 'L:camp', draw: (l, k) => <Section pkey={k} leaving={l}><Head title={plan.title} flip={`${k}-h`} />{campaign}</Section> })
      if (plan.parked && plan.parked.rows.length) { const pk = plan.parked; items.push({ key: 'L:park', draw: (l, k) => <Section pkey={k} leaving={l} style={PARKED_PLAN_SECTION}><ParkedBody parked={pk} inset={PARKED_PLAN_INSET} /></Section> }) }
    } else {
      items.push({ key: 'L:plan', draw: (l, k) => <PlanSection plan={plan} leaving={l} pkey={k} /> })
      if (plan.requirements) { const rq = plan.requirements; items.push({ key: 'L:req', draw: (l, k) => <ReqSection title={PLAN.requirements} summary={rq.summary} rows={rq.rows} empty={rq.empty} leaving={l} pkey={k} /> }) }
    }
    items.push({ key: 'L:health', draw: (l, k) => <HealthSection health={plan.health} leaving={l} pkey={k} /> })
  }
  const shown = useFreshPresence(items, i => i.key, col, engine)
  // the column's width moves outside a commit when its scrollbar comes or goes: rows that wrap again glide (width.ts)
  // and a commit is measured at the painted width, whatever its unsettled rows do to the scrollbar meanwhile;
  // onSettled ends the hold (pinned layout read, then a settle at once if the width really changed)
  const hold = useWidthSettle(col, engine, LEFT_SEL)
  // while the plan is read: the mockup's two plain lines (drawn at once), after the sections that were there,
  // which fold out where they were (mockup morph keeps a leaving node after the node it followed)
  return (
    <MotionColumn engine={engine} elRef={col} onSettled={hold.unpin}>
      <WidthPin hold={hold} />
      {shown.map(e => <Fragment key={e.key}>{e.item.item.draw(e.leaving, e.key)}</Fragment>)}
      {plan.loading && <><Head title={plan.title} /><div className={cx('muted')} style={MUTED_LINE}>{plan.loading}</div></>}
    </MotionColumn>
  )
})

/** A section heading; inside a section it carries its own motion key (`flip`), so a height change of it glides by itself. */
function Head({ title, flip, children }: { title: string; flip?: string; children?: ReactNode }) {
  return <div className={cx('plan-h')} role="heading" aria-level={3} data-flip={flip}><b>{title}</b>{children}</div>
}

/** A section of the column; its motion key is its presence key (`L:camp`, or `L:camp~1` for a copy drawn while the old one folds). */
function Section({ pkey, leaving, style, children }: { pkey: string; leaving: boolean; style?: CSSProperties; children: ReactNode }) {
  return <section className={leaving ? cx('folding') : undefined} data-flip={pkey} data-key={pkey} style={style}>{children}</section>
}

type PlanItem = { key: string; kind: 'empty'; text: string; pad6: boolean } | { key: string; kind: 'why'; label: string; path: string } | { key: string; kind: 'ms'; group: MilestoneGroupView } | { key: string; kind: 'row'; row: MilestoneGroupView['rows'][number] }

/** "Plan": the empty sentence, or "Why this order", then each milestone's header and its task rows (one flat keyed list, mockup). */
const PlanSection = memo(function PlanSection({ plan, leaving, pkey }: { plan: PlanColumnView; leaving: boolean; pkey: string }) {
  const pane = usePane()
  const engine = useMotion()
  const box = useRef<HTMLElement>(null)
  const items: PlanItem[] = []
  if (plan.empty !== null || plan.groups.length === 0) items.push({ key: 'L:plan-empty', kind: 'empty', text: plan.empty ?? plan.unavailable.tasks ?? EMPTY.plan, pad6: !!plan.requirements })
  else {
    if (plan.why && plan.planFile) items.push({ key: 'L:whyo', kind: 'why', label: plan.why, path: plan.planFile.path })
    for (const g of plan.groups) {
      items.push({ key: `L:ms:${g.name}`, kind: 'ms', group: g })
      for (const r of g.rows) items.push({ key: `L:t:${String(r.id)}`, kind: 'row', row: r })
    }
  }
  const shown = useFreshPresence(items, i => i.key, box, engine)
  const file = plan.planFile
  return (
    <section ref={box} className={leaving ? cx('folding') : undefined} data-flip={pkey} data-key={pkey}>
      <Head title={plan.title} flip={`${pkey}-h`}>
        {file && <button type="button" className={cx('link code')} data-act="openplan" style={PLAN_FILE} onClick={() => { pane.actions.openFile(file.path) }}>{file.name}</button>}
      </Head>
      {shown.map(e => {
        const it = e.item.item, f = e.item.flip, l = e.leaving
        switch (it.kind) {
          case 'empty': return <div key={e.key} className={cx('muted', l && 'folding')} style={it.pad6 ? MUTED_LINE_6 : MUTED_LINE} data-flip={f} data-key={e.key}>{it.text}</div>
          case 'why': return <WhyOrder key={e.key} label={it.label} path={it.path} pkey={f} leaving={l} />
          case 'ms': return <MilestoneHead key={e.key} group={it.group} flip={f} pkey={e.key} leaving={l} />
          case 'row': return <PlanRow key={e.key} row={it.row} planColumn flip={f} pkey={e.key} fold leaving={l} />
        }
      })}
    </section>
  )
})

/** A milestone's header (mockup `.ms-h`): name, due date, "overdue" in `wait`, and "1 of 3". */
const MilestoneHead = memo(function MilestoneHead({ group, flip, pkey, leaving }: { group: MilestoneGroupView; flip: string; pkey: string; leaving: boolean }) {
  return (
    <div className={cx('ms-h', leaving && 'folding')} data-flip={flip} data-key={pkey}>
      <span><b>{group.name}</b>{group.due}{group.overdue && <> <span className={cx('od')}>{PLAN.overdue}</span></>}</span>
      <span>{group.progress}</span>
    </div>
  )
})

/**
 * The paragraph of "Why this order" when there is no prose to show: while the read is pending, after a failed
 * read (closing and opening asks again) and when the plan has none (hand-off review R3-10).
 */
const WHY = { loading: PLAN.whyLoading, failed: PLAN.whyFailed, none: PLAN.whyNone } as const

/**
 * "Why this order" (5.9): the plan's overview prose, fetched the first time the disclosure opens. No tab stop
 * while it folds out. The paragraph is never empty: it says that the plan is being read, that the read failed
 * (the next opening asks again), or that the plan has no such prose.
 */
const WhyOrder = memo(function WhyOrder({ label, path, pkey, leaving }: { label: string; path: string; pkey: string; leaving: boolean }) {
  const pane = usePane()
  // a promise result: drawn in the frame's one render through the pane's update gate (D.1)
  const [got, setGot] = useFrameState<{ path: string; text: string | null } | null>(useMotion().gate, null)
  const asked = useRef<string | null>(null)
  const onToggle = (e: SyntheticEvent<HTMLDetailsElement>): void => {
    if (!e.currentTarget.open || asked.current === path) return
    asked.current = path
    // a new read (first opening, another plan file, or a retry): the line says so until it answers
    setGot(null)
    pane.actions.fetchDoc(path).then(
      md => { if (asked.current === path) setGot({ path, text: overviewText(md) }) },
      () => { if (asked.current === path) { asked.current = null; setGot({ path, text: null }) } },
    )
  }
  const mine = got && got.path === path ? got : null
  const text = !mine ? WHY.loading : mine.text === null ? WHY.failed : (mine.text.trim() ? mine.text : WHY.none)
  return (
    <details className={cx('whyo', leaving && 'folding')} data-flip={pkey} data-key={pkey} onToggle={onToggle}>
      <summary tabIndex={leaving ? -1 : undefined}><Icon name="chev" size={12} />{label}</summary>
      <p>{text}</p>
    </details>
  )
})

/** "Requirements" with "6 of 9 covered": rows fold in and out. */
const ReqSection = memo(function ReqSection({ title, summary, rows, empty, leaving, pkey }: { title: string; summary: string; rows: readonly RequirementRowView[]; empty: string | null; leaving: boolean; pkey: string }) {
  const engine = useMotion()
  const box = useRef<HTMLElement>(null)
  // a leaving row draws only from its captured item: the empty sentence is captured with it, because the
  // model clears `empty` in the same push that brings the first requirements (an empty leaving row has no
  // height, so its fold would end at once and Health would jump; A09 parity round 2, r-left 19 px)
  type R = { key: string; row: RequirementRowView | null; text: string }
  const items: R[] = rows.length ? rows.map(r => ({ key: `L:q:${r.id}`, row: r, text: '' })) : [{ key: 'L:req-empty', row: null, text: empty ?? EMPTY.requirements }]
  const shown = useFreshPresence(items, i => i.key, box, engine)
  return (
    <section ref={box} className={leaving ? cx('folding') : undefined} data-flip={pkey} data-key={pkey}>
      <Head title={title} flip={`${pkey}-h`}><span className={cx('muted')}>{summary}</span></Head>
      {shown.map(e => (e.item.item.row
        ? <ReqRow key={e.key} row={e.item.item.row} planColumn flip={e.item.flip} pkey={e.key} fold leaving={e.leaving} />
        : <div key={e.key} className={cx('muted', e.leaving && 'folding')} style={MUTED_LINE} data-flip={e.item.flip} data-key={e.key}>{e.item.item.text}</div>))}
    </section>
  )
})

/** "Health" (5.9 item 4): last gate check, kit and mode, guards, the Activity link and, in a running campaign, "Stop campaign". */
const HealthSection = memo(function HealthSection({ health, leaving, pkey }: { health: PlanColumnView['health']; leaving: boolean; pkey: string }) {
  const pane = usePane()
  return (
    <section className={leaving ? cx('folding') : undefined} data-flip={pkey} data-key={pkey}>
      <Head title={PLAN.health} flip={`${pkey}-h`} />
      <div className={cx('healthl')}>
        <span className={cx('kd')}>{health.lastCheck}</span>
        <span>{health.kit}</span>
        <span>{health.guards}</span>
        <button type="button" className={cx('link')} data-open="log" onClick={() => { pane.open('log') }}>{health.activity}</button>
        {health.stopCampaign && <button type="button" className={cx('link')} data-act="stopask2" onClick={() => { pane.act('stopask2') }}>{health.stopCampaign}</button>}
      </div>
    </section>
  )
})
