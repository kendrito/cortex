/**
 * Focus rescue (adversarial round 1, P6-2a; FINAL-DESIGN 13): a control that had keyboard focus must not
 * drop it to `<body>` when the pane re-renders it away. The Now card re-keys its content on a new event,
 * its Approve button turns disabled while the action is in flight, the note box's Send and Cancel unmount
 * when it closes, and the detection strip swaps its whole content on "Stop campaign", "Keep going" and
 * "Stop". After such a commit, focus goes to the control with the same `data-act` in the new content
 * (or the `alt` one named for it), else to the box itself (which carries `tabIndex={-1}`).
 *
 * Only a loss caused by the pane is rescued: the control had focus when the last commit ended, and focus
 * did not move to another element since (a `focusout` towards another element, or one whose control is
 * still there and enabled a moment later, means the person moved it). Nothing runs per frame: one
 * `focusin` / `focusout` pair on the box and a check after each commit of the owning component.
 */

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { clsSel } from '../../styles/cls.js'

type Ctl = HTMLElement & { disabled?: boolean }

/** A control the render took away: removed from the document, or disabled. */
function focusLost(el: Ctl): boolean {
  return !el.isConnected || el.disabled === true
}

/**
 * Where focus goes after `from` was lost inside `box`: the enabled control with the same `data-act`, else
 * the enabled control named by `alt[act]`, else the box.
 */
function keepFocusTarget(box: HTMLElement, from: Ctl, alt?: Readonly<Record<string, string>>): HTMLElement {
  const act = from.getAttribute('data-act')
  const pick = (name: string | undefined): HTMLElement | null => {
    if (!name) return null
    for (const el of Array.from(box.querySelectorAll<Ctl>(`[data-act="${name}"]`))) if (el !== from && !focusLost(el)) return el
    return null
  }
  return pick(act ?? undefined) ?? pick(act ? alt?.[act] : undefined) ?? box
}

/**
 * Keeps keyboard focus inside `box` when a commit of the calling component removes or disables the
 * focused control. Call it in the component that owns `box`; it checks after every commit of it.
 */
export function useKeepFocus(box: RefObject<HTMLElement>, alt?: Readonly<Record<string, string>>): void {
  const last = useRef<Ctl | null>(null)
  const had = useRef(false)
  const altRef = useRef(alt)
  altRef.current = alt
  // listeners once: the box element lives as long as the component (callers render it unconditionally)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return undefined
    const onIn = (e: FocusEvent): void => {
      const t = e.target as Ctl | null
      last.current = t && t !== el ? t : null
      had.current = last.current !== null
    }
    const onOut = (e: FocusEvent): void => {
      const t = e.target as Ctl | null
      if (!t || t !== last.current) return
      // focus went to another element: the person moved it
      if (e.relatedTarget !== null) { had.current = false; return }
      // focus went nowhere: a removal or a disable by the render (checked after the commit, which runs
      // first), or the person clicked an empty area (the control is still there a moment later)
      queueMicrotask(() => { if (last.current === t && !focusLost(t)) had.current = false })
    }
    el.addEventListener('focusin', onIn)
    el.addEventListener('focusout', onOut)
    return () => { el.removeEventListener('focusin', onIn); el.removeEventListener('focusout', onOut) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = box.current
    const from = last.current
    if (!el || !from || !had.current || !focusLost(from)) return
    const doc = el.ownerDocument
    const active = doc.activeElement
    if (active !== null && active !== doc.body && active !== from) { had.current = false; return }
    const to = keepFocusTarget(el, from, altRef.current)
    to.focus({ preventScroll: true })
    // focusin on the new target records it; a box that took focus itself is not a control
    if (to === el) { last.current = null; had.current = false }
  })
}

/**
 * Focus survives the box itself leaving (adversarial round 2, R2-2): `useKeepFocus` checks after the box's
 * own commits, so it covers what the box swaps, not the box being unmounted (the detection strip leaves
 * as soon as the campaign passes design, the run finishes or the detection turns general). When the box
 * holds focus as it unmounts, focus moves after the commit (a microtask, before paint) to the first of
 * `standIns` (selectors inside the pane root) that can take it, unless something else took focus in
 * between. Nothing runs on ordinary updates: one layout effect on mount, its cleanup on unmount (React
 * runs it while the box is still in the document, so the focus is still seen there).
 */
export function useLeaveRescue(box: RefObject<HTMLElement>, standIns: readonly string[]): void {
  const list = useRef(standIns)
  list.current = standIns
  useLayoutEffect(() => {
    const el = box.current
    return () => {
      if (!el) return
      const doc = el.ownerDocument
      const a = doc.activeElement
      if (a === null || a === doc.body || !el.contains(a)) return
      const scope: ParentNode = el.closest(clsSel('root')) ?? doc
      const sels = list.current
      queueMicrotask(() => {
        const now = doc.activeElement
        // someone else placed focus in between: leave it
        if (now !== null && now !== doc.body && now.isConnected && !el.contains(now)) return
        for (const sel of sels) {
          const t = scope.querySelector<Ctl>(sel)
          if (!t || !t.isConnected || el.contains(t) || t.closest('[inert]') || focusLost(t)) continue
          t.focus({ preventScroll: true })
          return
        }
      })
    }
  }, [box])
}

/**
 * Covered content leaves the Tab order and the accessibility tree (adversarial P6-4): while `on`, every
 * child of `parent` that `covered` accepts carries `inert`; when it turns off they lose it. Checked after
 * each commit of the caller while on (and once more after), so a child that mounts while the cover is up
 * is covered too; setting an attribute to the state it has changes nothing in the document.
 */
export function useInertSiblings(parent: RefObject<HTMLElement>, on: boolean, covered: (child: Element) => boolean): void {
  const applied = useRef(false)
  useLayoutEffect(() => {
    if (!on && !applied.current) return
    const el = parent.current
    if (!el) return
    for (const c of Array.from(el.children)) if (covered(c)) c.toggleAttribute('inert', on)
    applied.current = on
  })
}
