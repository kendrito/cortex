/**
 * One lane (FINAL-DESIGN 5.6, 8.2; mockup laneEl and updateLane): a task, a module or the staff lane.
 *
 * Task lane header (a button, `aria-expanded`, `aria-controls`): the gate ring (26 px in flight, 16 px on
 * an "Up next" or "Complete" line), number and title (one line with an ellipsis while collapsed, the whole
 * title wrapped while expanded), on the right the folded-agent count ("2 done", its width reserved from
 * the start) or, on a list line, the short commit or "after 42", and the chevron. In flight a second line
 * holds the rail and the status word, which never truncates. Module lanes show the module's proportional
 * ring and "48 of 120 verified". The staff lane (agents with no task) is not a button.
 *
 * The detail expands inline under the header (`grid-template-rows` 0fr to 1fr, 300 ms; one lane open at a
 * time, `PaneUi.open`). Its content stays while the lane closes, so it folds instead of vanishing (mockup:
 * the detail is only rewritten while open). Under the header hang the lane's agent rows (at most four, then
 * "+n more agents"); rows arrive and fold through the motion layer's presence helper.
 *
 * A header whose height changes with no render (its status word or title wraps, or stops wrapping, when
 * the column's scrollbar comes or goes) glides, and its agent rows follow it (reflow.ts); a lane that
 * opens or closes holds that watch while its detail moves. A lane that folds out keeps the width it was
 * painted with until it is gone, so its header and rows never re-wrap while it leaves (reflow.ts rule 2).
 */

import { memo, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { AgentRowView, ModuleDetailView, ModuleLaneView, StaffLaneView, TaskDetailView, TaskLaneView } from '../../model/index.js'
import { useMotion, usePresence } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { Icon } from '../shell/Icon.js'
import { AgentRow, MoreRow } from './AgentRow.js'
import { useFocusRescue } from './focus.js'
import { GateRail } from './GateRail.js'
import { GateRing, ModRing } from './GateRing.js'
import { laneDomKey, laneFlip, nextLaneHeader, type LaneSection } from './paint.js'
import { holdWidth, OPEN_HOLD_MS, watchReflow } from './reflow.js'
import { LANE_SLOTS } from './slots.js'
import { TaskDetail } from './TaskDetail.js'

/** Up and Down between lane headers (mockup keydown on `button.lane-h`). */
function onHeaderKey(e: KeyboardEvent<HTMLButtonElement>): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  nextLaneHeader(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1)?.focus()
}

type Expandable = TaskLaneView | ModuleLaneView

export interface LaneProps {
  lane: TaskLaneView | ModuleLaneView | StaffLaneView
  /** The lane is folding out (presence). */
  leaving?: boolean
}

export const Lane = memo(function Lane({ lane, leaving = false }: LaneProps) {
  const flip = laneFlip(lane.section, lane.key)
  // focus inside a lane that leaves moves to its new header, or the next or previous one (focus.ts)
  const box = useRef<HTMLDivElement>(null)
  useFocusRescue(box, leaving, 'lane')
  // a lane that folds out keeps its painted width, so nothing in it re-wraps when the column's scrollbar
  // comes or goes during the fold; a lane that is wanted again gets its own widths back (reflow.ts rule
  // 2). A passive effect: the width is read once the column has settled this commit. Never under reduced
  // motion (no lane is rendered leaving then).
  useEffect(() => (leaving ? holdWidth(box.current) : undefined), [leaving])
  if (lane.kind === 'staff') {
    return (
      <div className={cx('lane', leaving && 'folding')} data-key={lane.key} data-flip={flip} ref={box}>
        <div className={cx('lane-h')}>
          <span style={{ width: 26, height: 26, display: 'grid', placeItems: 'center', color: 'var(--aidlc-ink-3-mark)', flex: 'none' }}><Icon name="plan" size={16} /></span>
          <span className={cx('tt')}><span className={cx('who')}>{lane.label}</span><span className={cx('l2')}><span className={cx('st tone-idle')}>{lane.sub}</span></span></span>
        </div>
        <div className={cx('ld')}><div><div className={cx('ldi')} /></div></div>
        <AgentRows agents={lane.agents} more={lane.more} moreText={lane.moreText} moreAria={lane.moreAria} />
      </div>
    )
  }
  return <ExpandableLane lane={lane} leaving={leaving} flip={flip} box={box} />
})

const ExpandableLane = memo(function ExpandableLane({ lane, leaving, flip, box }: { lane: Expandable; leaving: boolean; flip: string; box: RefObject<HTMLDivElement> }) {
  const pane = usePane()
  const engine = useMotion()
  const uid = useId()
  const section: LaneSection = lane.section
  const compact = section !== 'flight'
  const dom = laneDomKey(section, lane.key)
  // the header and its detail have element ids of their own, as the mockup's `lh-f-t-41` / `ld-up-t-44` do:
  // a task that changes section is a new element there (it grows in) while the old one folds out where it
  // was (FINAL-DESIGN 10 r4 rule 4), so the two headers are never taken for one element moving between
  // sections (the jump probe keys rows by id first, then by `data-lane`, which both headers share)
  const lhId = `${uid}lh`
  const ldId = `${uid}ld`
  const open = lane.expanded && !leaving
  // the detail is rewritten only while the lane is open; closing keeps it, so it folds with the lane
  const held = useRef<TaskDetailView | ModuleDetailView | null>(null)
  if (lane.detail) held.current = lane.detail
  // a closed detail keeps its content for the fold, but nothing in it can take focus or be read (it is not shown)
  const ld = useRef<HTMLDivElement>(null)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    ld.current?.toggleAttribute('inert', !open)
    // the detail opens or closes on a CSS transition: while it moves the column can gain or lose its
    // scrollbar, and a header that gains or loses a line then must glide (reflow.ts). Not on the first draw.
    if (mounted.current) watchReflow(engine, ld.current, OPEN_HOLD_MS)
    mounted.current = true
  }, [open, engine])
  const key = lane.key
  const toggle = (): void => { pane.setUi(u => ({ open: u.open === key ? null : key })) }
  return (
    <div className={cx('lane', leaving && 'folding')} data-key={lane.key} data-flip={flip} ref={box}>
      <button
        type="button"
        className={cx('lane-h')}
        id={lhId}
        {...aid(`lh-${dom}`)}
        data-lane={lane.key}
        aria-expanded={open}
        aria-controls={ldId}
        aria-label={lane.aria}
        tabIndex={leaving ? -1 : undefined}
        onClick={toggle}
        onKeyDown={onHeaderKey}
      >
        {lane.kind === 'task'
          ? <TaskHeader id={lane.id} title={lane.title} ring={lane.ring} rail={lane.rail} word={lane.word} tone={lane.tone} foldedText={lane.foldedText} right={lane.right} rightCode={lane.rightCode} compact={compact} />
          : <ModuleHeader id={lane.id} stats={lane.stats} pct={lane.pct} line={lane.line} tone={lane.tone} compact={compact} />}
      </button>
      <div className={cx('ld', open && 'open')} id={ldId} {...aid(`ld-${dom}`)} ref={ld}>
        <div><div className={cx('ldi')}>{renderDetail(lane, held.current)}</div></div>
      </div>
      {!compact && <AgentRows agents={lane.agents} more={lane.more} moreText={lane.moreText} moreAria={lane.moreAria} />}
    </div>
  )
})

function renderDetail(lane: Expandable, held: TaskDetailView | ModuleDetailView | null): ReactNode {
  if (!held) return null
  if (lane.kind === 'task') return <TaskDetail detail={held as TaskDetailView} />
  // campaign content (A08d), wired through LANE_SLOTS; empty until then
  const Slot = LANE_SLOTS.ModuleDetail
  return Slot ? <Slot moduleId={lane.id} detail={held as ModuleDetailView} /> : null
}

type TaskHeaderProps = Pick<TaskLaneView, 'id' | 'title' | 'ring' | 'rail' | 'word' | 'tone' | 'foldedText' | 'right' | 'rightCode'> & { compact: boolean }

/** Props are the header's own fields (shared by identity), so an agent-only update never re-renders it (D.1). */
const TaskHeader = memo(function TaskHeader(lane: TaskHeaderProps) {
  const compact = lane.compact
  let right: ReactNode
  if (compact) right = lane.right ? <span className={cx('fold', lane.rightCode && 'code')}>{lane.right}</span> : null
  else right = <span className={cx('fold rsv')}>{lane.foldedText}</span>
  return (
    <>
      <GateRing statuses={lane.ring} size={compact ? 16 : 26} />
      <span className={cx('tt')}>
        <span className={cx('l1')}>
          <span className={cx('who')}><span className={cx('n')}>{lane.id}</span>{lane.title}</span>
          {right}
          <span className={cx('chev')}><Icon name="chev" size={14} /></span>
        </span>
        {!compact && (
          <span className={cx('l2')}>
            <GateRail statuses={lane.rail} />
            <span className={cx('st', `tone-${lane.tone}`)}>{lane.word}</span>
          </span>
        )}
      </span>
    </>
  )
})

type ModuleHeaderProps = Pick<ModuleLaneView, 'id' | 'stats' | 'pct' | 'line' | 'tone'> & { compact: boolean }

const ModuleHeader = memo(function ModuleHeader(lane: ModuleHeaderProps) {
  const compact = lane.compact
  return (
    <>
      <ModRing stats={lane.stats} size={compact ? 16 : 26} />
      <span className={cx('tt')}>
        <span className={cx('l1')}>
          <span className={cx('who')}><span className={cx('code')} style={{ fontWeight: 600 }}>{lane.id}</span></span>
          {compact && <span className={cx('fold')}>{`${String(lane.pct)}%`}</span>}
          <span className={cx('chev')}><Icon name="chev" size={14} /></span>
        </span>
        {!compact && (
          <span className={cx('l2')}>
            <span className={cx('st', `tone-${lane.tone}`)} style={{ fontWeight: 400 }}>{lane.line}</span>
          </span>
        )}
      </span>
    </>
  )
})

type RowItem = { k: string; a: AgentRowView } | { k: 'more'; more: { text: string; aria: string } }

interface AgentRowsProps { agents: readonly AgentRowView[]; more: number; moreText: string | null; moreAria: string | null }

/**
 * The lane's agent rows on their dashed branch (mockup renderAgentRows): spawn order, at most four, then
 * the "+n more agents" row. A new row grows in once; a row that leaves folds where it is.
 */
const AgentRows = memo(function AgentRows({ agents, more, moreText, moreAria }: AgentRowsProps) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const items: RowItem[] = agents.map(a => ({ k: a.key, a }))
  if (more > 0 && moreText) items.push({ k: 'more', more: { text: moreText, aria: moreAria ?? moreText } })
  const rows = usePresence(items, i => i.k, box, engine)
  return (
    <div className={cx('agents')} ref={box}>
      {rows.map(e => ('a' in e.item
        ? <AgentRow key={e.key} row={e.item.a} leaving={e.leaving} />
        : <MoreRow key={e.key} text={e.item.more.text} aria={e.item.more.aria} leaving={e.leaving} />))}
    </div>
  )
})
