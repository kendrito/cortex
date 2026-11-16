/**
 * One node of the living map (FINAL-DESIGN 6.1; mockup renderMap `fillNode` and `place`): the
 * orchestrator, a task or module station, a group station, a ghost station, an overflow chip or an agent.
 * A module station's inside is A08d's `ModStationBody`.
 * HTML buttons positioned with `transform` only (motion/glide.ts): a node enters once from its origin
 * (the agent that handed off, its station or the orchestrator) with its label hidden until it arrives,
 * and afterwards moves only when its own place changes (its own re-seat, or a station glide), which the
 * jump probe sees as `data-aidlc-reseat`. Memoised on its own view slice: an activity-only update
 * re-renders only that agent's node (D.1).
 */

import { memo, useEffect, useLayoutEffect, useRef } from 'react'
import { LANES, nodeOrigin, type MapNodeView } from '../../model/index.js'
import { enterNode, glideNode, placeAt } from '../../motion/glide.js'
import { Swap, useFrameState, useMotion } from '../../motion/react.js'
import { cx } from '../../styles/cls.js'
import { Icon } from '../shell/Icon.js'
import { NameLine } from '../lanes/AgentRow.js'
import { GateRingSvg, GroupRingSvg } from '../lanes/GateRing.js'
import { ModStationBody } from '../campaign/index.js'

export interface MapNodeProps {
  node: MapNodeView
  leaving: boolean
  /** This node holds the map's one tab stop (roving focus, FINAL-DESIGN 13). */
  tabStop: boolean
  /** Centre of the node it enters from: given only to a node that is new while motion is live. */
  enterFrom: { x: number; y: number } | null
  /** Ghost stations leave in this update: the first real stations wait for them (10 r3 rule 6). */
  afterGhosts: boolean
}

/** The mockup's `place()` kind of a node. */
export function placeKind(n: MapNodeView): 'orch' | 'st' | 'group' | 'ghost' | 'chip' | 'ag' {
  switch (n.kind) {
    case 'orch': return 'orch'
    case 'task': case 'mod': return 'st'
    case 'group': return 'group'
    case 'ghost': return 'ghost'
    case 'chip': return 'chip'
    case 'agent': return 'ag'
  }
}

const NODE_H: Readonly<Record<ReturnType<typeof placeKind>, number | undefined>> = { st: 52, group: 52, ghost: 52, ag: 32, chip: undefined, orch: undefined }
const BLOCK = { display: 'block' } as const
const W600 = { fontWeight: 600 } as const
const FILL = { position: 'absolute', inset: 0 } as const
const NOWRAP = { whiteSpace: 'nowrap' } as const
const ACT_BAD = { color: 'var(--aidlc-bad-text)' } as const
const ACT_INK2 = { color: 'var(--aidlc-ink-2)' } as const
const ENTER = cx('enter')
const now = (): number => (globalThis.performance ? globalThis.performance.now() : Date.now())

/** The node's class list in mockup names (mockup fillNode `cls`). */
export function nodeClass(n: MapNodeView, leaving: boolean, arriving: boolean): string {
  const extra = leaving ? (n.kind === 'ghost' ? 'leave fast' : 'leave') : arriving ? 'arr' : null
  switch (n.kind) {
    case 'orch': return cx('mn n-orch', `s-${n.status}`, extra)
    case 'task': return cx('mn', n.selected && 'sel', n.pending && 'pending', 'n-st', extra)
    case 'mod': return cx('mn', n.selected && 'sel', 'n-st', extra)
    case 'group': return cx('mn n-st group', extra)
    case 'ghost': return cx('mn n-ghost', n.text && 'has-l', extra)
    case 'chip': return cx('mn n-chip', extra)
    case 'agent': return cx('mn n-ag', `s-${n.status}`, (n.status === 'done' || n.status === 'failed') && 'linger', n.selected && 'sel', extra)
  }
}

export const MapNode = memo(function MapNode({ node, leaving, tabStop, enterFrom, afterGhosts }: MapNodeProps) {
  const engine = useMotion()
  const ref = useRef<HTMLElement | null>(null)
  const setRef = useRef((el: HTMLElement | null): void => { ref.current = el }).current
  const placed = useRef(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  // arriving (label hidden while the node travels in) is true from the node's first render, so the
  // entering commit is the only one; the timer that clears it is a gate job (D.1 one commit per frame)
  const [arriving, setArriving] = useFrameState(engine.gate, () => enterFrom !== null && engine.live())
  const status = node.kind === 'agent' ? node.status : null
  const lastStatus = useRef(status)
  // a failed agent ripples once from its node (FINAL-DESIGN 10), never on its first drawing: derived in
  // render from the status the last commit drew (no state, so no second commit)
  const rippleOn = useRef(false)
  const ripple = status === 'failed' && (rippleOn.current || (lastStatus.current !== null && lastStatus.current !== 'failed' && engine.live()))

  useEffect(() => () => { for (const t of timers.current) clearTimeout(t) }, [])

  // place, enter once, then glide only when this node's own place changes (mockup place / enter / re-seat)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || leaving) return
    const k = placeKind(node)
    const w = k === 'orch' ? el.offsetWidth : 0
    const to = nodeOrigin(k, node.x, node.y, w)
    const reduced = !engine.live()
    if (!placed.current) {
      placed.current = true
      const from = enterFrom && !reduced ? nodeOrigin(k, enterFrom.x, enterFrom.y, w) : null
      const setTimer = (fn: () => void, ms: number): unknown => { const t = setTimeout(fn, ms); timers.current.push(t); return t }
      // Every node of a commit is in the tree before the first of these effects runs, and a layout read
      // made for an earlier node (the orchestrator's width, the read that starts an earlier node's enter
      // glide) gives this one a computed style without a place. Placed after that, it would glide in from
      // the map's corner with its label shown (a whole first drawing piled there, parity round 7). So the
      // first place is written with transitions off and read once: the node starts where the mockup's
      // does (at its origin, faded out, or at its seat), whatever was read before it.
      // Also while motion is not armed yet (the first drawing): the style sheet's transition is there all the same.
      el.style.transition = 'none'
      if (from) { el.classList.add(ENTER); placeAt(el, from.x, from.y) } else placeAt(el, to.x, to.y)
      void el.offsetWidth
      el.style.transition = ''
      enterNode(el, to, { from, reduced, afterGhosts, now: now(), setTimer })
      if (from) setTimer(() => { setArriving(false) }, afterGhosts ? 450 : 300)
      else if (arriving) setArriving(false) // motion turned off between the render and this effect
      return
    }
    glideNode(el, to, reduced, now())
  })

  // what this commit drew: the ripple holds while the agent stays failed, and the next render compares
  // against this status
  useLayoutEffect(() => { rippleOn.current = ripple; lastStatus.current = status })

  const k = placeKind(node)
  const cls = nodeClass(node, leaving, arriving)
  const h = NODE_H[k]
  const style = h === undefined ? undefined : { height: h }
  if (node.kind === 'ghost') {
    return (
      <div ref={setRef} className={cls} data-key={node.key} aria-hidden="true" style={style}>
        <span className={cx('gdisc')} />
        {node.text && <span className={cx('glbl')}>{node.text}</span>}
      </div>
    )
  }
  return (
    <button
      ref={setRef}
      type="button"
      className={cls}
      data-key={node.key}
      data-sel={node.sel ?? undefined}
      data-station={node.kind === 'agent' ? (node.staff ? 'staff' : node.station ?? '') : undefined}
      aria-label={node.aria}
      tabIndex={tabStop && !leaving ? 0 : -1}
      style={style}
    >
      <NodeBody node={node} ripple={ripple} />
    </button>
  )
})

function NodeBody({ node, ripple }: { node: Exclude<MapNodeView, { kind: 'ghost' }>; ripple: boolean }) {
  switch (node.kind) {
    case 'orch':
      return (
        <>
          <span className={cx('core')}><Icon name="orch" size={24} sw={1.5} /></span>
          <span className={cx('lbl')} style={{ width: node.labelWidth }}>
            <span className={cx('who')} style={BLOCK}>{LANES.orchestrator}</span>
            <span className={cx('act')}>{node.activity}</span>
          </span>
        </>
      )
    case 'task':
      return (
        <>
          <span className={cx('disc')}><span className={cx('kd')} style={FILL}><GateRingSvg statuses={node.ring} size={48} /></span><b>{node.id}</b></span>
          <span className={cx('lbl')}>
            <span className={cx('who')} style={W600}>{node.title}</span>
            <span className={cx('act')} style={BLOCK}>
              <span className={cx(`tone-${node.tone}`, 'stw')}>{node.word}</span>
              {node.done && <>, <span style={NOWRAP}>{node.done}</span></>}
            </span>
          </span>
        </>
      )
    case 'mod':
      // a module station's inside is A08d's (campaign/Stations.tsx); this node is the button around it
      return <ModStationBody node={node} />
    case 'group':
      return (
        <>
          <span className={cx('disc')}><GroupRingSvg kind={node.group} /><b>{node.n}</b></span>
          <span className={cx('lbl')}>
            <span className={cx('who')} style={W600}>{node.title}</span>
            <span className={cx('act')} style={BLOCK}>{node.sub}</span>
          </span>
        </>
      )
    case 'chip':
      return <>{node.text}</>
    case 'agent':
      return (
        <>
          <span className={cx('anode', `s-${node.status}`, ripple && 'ripple')}><Icon name={node.glyph} size={14} sw={1.8} /></span>
          <span className={cx('lbl')} style={{ width: node.labelWidth }}>
            <NameLine name={node.name} attempt={node.attempt} from={node.from} fromLabel={node.fromLabel} />
            <span className={cx('act')} style={node.status === 'failed' ? ACT_BAD : ACT_INK2}><Swap text={node.activity} /></span>
          </span>
        </>
      )
  }
}
