/**
 * Focus survives a lane or an agent row that leaves (FINAL-DESIGN 11 item 9, 13; defect P6-2 case 3).
 *
 * A lane that leaves (a task that starts, finishes or moves section; a module that goes to a list line)
 * and an agent row that folds out stay in the document while they fold (`tabIndex -1`), then React
 * removes them. When the leaving element held focus, focus would fall to the document body and the next
 * Tab would start at the top of the host app. So, before that can happen, focus moves to the nearest stable
 * stand-in, without scrolling and without an announcement:
 *
 * - a row: the next row of its lane, else the row before it, else its lane header;
 * - a lane (or anything in it): the same lane's header in its new section (the task that moved), else the
 *   next lane header in document order, else the one before, else the orchestrator row.
 *
 * With motion on, the element is marked leaving in one commit and removed after its fold: the move happens
 * in that commit's layout effect (before the column settles and before paint). With motion off (reduced,
 * hidden tab) it is removed at once: the stand-ins are listed in the unmount cleanup, while the element is
 * still in the document, and focus moves in a microtask after the commit, still before paint. Nothing moves
 * when focus was not inside the element, or when something else took focus in between.
 */

import { useLayoutEffect, type RefObject } from 'react'
import { FOLDING } from '../../motion/engine.js'
import { clsSel } from '../../styles/cls.js'

/** What leaves: a lane (task, module, staff) or one row under a lane (an agent row, "+n more agents"). */
export type LeaveKind = 'lane' | 'row'

const HEADER = `button${clsSel('lane-h')}`
const LANE = clsSel('lane')
const ORCH = `button${clsSel('orchrow')}`

/** True when focus is on `el` or inside it. */
export function holdsFocus(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false
  const doc = el.ownerDocument
  const a = doc.activeElement
  return a !== null && a !== doc.body && el.contains(a)
}

/** A stand-in that can take focus now: in the document, outside what leaves, not folding, not inert, enabled. */
function usable(c: Element | null | undefined, gone: HTMLElement): c is HTMLElement {
  if (!c || !c.isConnected || gone.contains(c)) return false
  if (c.closest(`.${FOLDING}`) || c.closest('[inert]')) return false
  return !(c as HTMLButtonElement).disabled && typeof (c as HTMLElement).focus === 'function'
}

function cssString(s: string): string {
  return s.replace(/["\\]/gu, '\\$&')
}

/**
 * The stand-ins of `el` in order, listed now (while `el` is in the document) and chosen later: returns a
 * function that gives the first one that can take focus at that time, or null.
 */
export function standIns(el: HTMLElement, kind: LeaveKind): () => HTMLElement | null {
  const scope: ParentNode = el.closest(clsSel('root')) ?? el.ownerDocument
  const lane = kind === 'lane' ? el : el.closest<HTMLElement>(LANE)
  const ownHeader = lane?.querySelector<HTMLElement>(`:scope > ${HEADER}`) ?? null
  const laneKey = ownHeader?.getAttribute('data-lane') ?? null
  const rows: HTMLElement[] = []
  if (kind === 'row' && el.parentElement) {
    const sibs = Array.from(el.parentElement.children).filter((c): c is HTMLElement => c.matches('button'))
    const i = sibs.indexOf(el)
    rows.push(...sibs.slice(i + 1), ...sibs.slice(0, Math.max(i, 0)).reverse())
  }
  const anchor = lane ?? el
  const after: HTMLElement[] = [], before: HTMLElement[] = []
  for (const h of Array.from(scope.querySelectorAll<HTMLElement>(HEADER))) {
    if (anchor.contains(h)) continue
    if (anchor.compareDocumentPosition(h) & 4 /* DOCUMENT_POSITION_FOLLOWING */) after.push(h)
    else before.unshift(h)
  }
  const orch = scope.querySelector<HTMLElement>(ORCH)
  return () => {
    for (const r of rows) if (usable(r, el)) return r
    // a row's lane header, when only the row leaves
    if (kind === 'row' && usable(ownHeader, el)) return ownHeader
    // the same lane in its new section: a new element with the same `data-lane` (one key per section)
    if (laneKey) {
      for (const h of Array.from(scope.querySelectorAll<HTMLElement>(`${HEADER}[data-lane="${cssString(laneKey)}"]`))) {
        if (h !== ownHeader && usable(h, anchor)) return h
      }
    }
    for (const h of after) if (usable(h, anchor)) return h
    for (const h of before) if (usable(h, anchor)) return h
    return usable(orch, anchor) ? orch : null
  }
}

/**
 * Moves focus off `el` to its stand-in when `el` holds it. `deferred`: `el` is about to be removed in this
 * commit (an unmount cleanup), so the stand-in is chosen in a microtask after the commit, when the new
 * section's header is in the document; it moves focus only if focus fell to the body (or nowhere) by then.
 */
export function rescueFocus(el: HTMLElement | null, kind: LeaveKind, deferred: boolean): void {
  if (!holdsFocus(el)) return
  const gone: HTMLElement = el
  const pick = standIns(gone, kind)
  const doc = gone.ownerDocument
  const run = (): void => {
    const a = doc.activeElement
    // someone else placed focus in between (or a rescue of an enclosing lane already ran): leave it
    if (a !== null && a !== doc.body && a.isConnected && !gone.contains(a)) return
    pick()?.focus({ preventScroll: true })
  }
  if (deferred) queueMicrotask(run)
  else run()
}

/**
 * The hook of a lane or row element: rescues focus when the element starts to leave (`leaving` turns true)
 * and when it is unmounted while still holding focus. No work on ordinary updates (D.1): the first effect
 * runs only when `leaving` changes, the second only on mount and unmount.
 */
export function useFocusRescue(ref: RefObject<HTMLElement>, leaving: boolean, kind: LeaveKind, on = true): void {
  useLayoutEffect(() => {
    if (on && leaving) rescueFocus(ref.current, kind, false)
  }, [ref, leaving, kind, on])
  useLayoutEffect(() => {
    const el = ref.current
    return () => { if (on) rescueFocus(el, kind, true) }
  }, [ref, kind, on])
}
