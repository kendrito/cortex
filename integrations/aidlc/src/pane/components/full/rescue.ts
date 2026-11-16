/**
 * Focus survives every update (FINAL-DESIGN 11 item 9, defect pass 6 P6-2): when the element that holds
 * keyboard focus in a roving group is removed from the page or leaves, focus moves, in the same commit,
 * before paint and without scrolling, to the same item drawn again, else the new tab stop. The same item
 * drawn again is an item that is still wanted but whose element was re-created (a timeline bar whose lane
 * index changed when a lane above it folded: React mounts it in its new lane's box). The new tab stop
 * takes focus when the focused item itself leaves (a map node that fades out or is removed at once, a
 * timeline bar that folds away). Nothing else moves focus: a person who left the group (focus elsewhere,
 * or a click on the page) is never pulled back.
 *
 * The check runs in a layout effect after every commit of the group's owner and costs one
 * `activeElement` read; the DOM is searched only when focus was actually lost (D.1).
 */

import { useLayoutEffect, useMemo, useRef, type FocusEvent, type RefObject } from 'react'

export interface FocusRescue {
  /** The group's focus handler: remembers which item holds focus. */
  track(e: FocusEvent<HTMLElement>): void
  /** The group's blur handler: forgets it when focus left the group on purpose (the item is still on the page). */
  untrack(e: FocusEvent<HTMLElement>): void
}

export interface RescueOptions {
  /** The group's box. */
  box: RefObject<HTMLElement | null>
  /** Selector of the group's focusable items. */
  sel: string
  /** An item's key (its `data-*` key). */
  keyOf: (el: HTMLElement) => string | undefined
  /** The item with this key is still wanted (not leaving). */
  wanted: (key: string) => boolean
  /** The key of the group's tab stop after this commit, or null when the group has none. */
  stop: string | null
  /** The group is hidden (its view is not shown): nothing can take focus there. */
  hidden: boolean
  /** Called with the stop's key after focus moved to it (the owner remembers it as its tab stop). */
  onRescue?: (key: string) => void
}

/** Moves focus to the new tab stop when the focused item of a roving group leaves. */
export function useFocusRescue(o: RescueOptions): FocusRescue {
  // the key of the item that held focus when focus was last seen inside the group; an item removed from
  // the page while focused moves focus to the body without a blur on a connected element, so this key is
  // what tells a lost focus from one the person moved away
  const held = useRef<string | null>(null)
  // the handlers read the options of the last commit (they run on events, after it)
  const opts = useRef(o)

  useLayoutEffect(() => {
    opts.current = o
    const { box, sel, keyOf, wanted, stop, hidden, onRescue } = o
    const root = box.current
    if (hidden || !root) return
    const doc = root.ownerDocument
    const active = doc.activeElement
    const onPage = active === null || active === doc.body
    const items = (): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(sel))
    if (active !== null && !onPage && root.contains(active)) {
      // focus is still in the group: rescue only when its item is leaving (it fades where it is)
      const item = active.closest<HTMLElement>(sel)
      const k = item ? keyOf(item) : undefined
      if (k === undefined || wanted(k)) return
    } else if (onPage && held.current !== null) {
      // the focused element was removed: the same item drawn again keeps focus (and stays held)
      const k = held.current
      if (wanted(k)) {
        const again = items().find(el => el !== active && keyOf(el) === k)
        if (again) { again.focus({ preventScroll: true }); return }
      }
    } else return
    const to = stop === null ? undefined : items().find(el => el !== active && keyOf(el) === stop)
    if (!to || stop === null) { held.current = null; return }
    held.current = stop
    to.focus({ preventScroll: true })
    onRescue?.(stop)
  })

  return useMemo<FocusRescue>(() => ({
    track: e => {
      const { sel, keyOf } = opts.current
      const item = (e.target as Element).closest<HTMLElement>(sel)
      held.current = item ? keyOf(item) ?? null : null
    },
    untrack: e => {
      const root = opts.current.box.current
      const next = e.relatedTarget as Node | null
      if (next && root?.contains(next)) return // moving inside the group: track() takes the new item
      // the item is still on the page: the person moved focus away. A removed item keeps its key, so
      // the next commit can tell that focus was lost with it.
      if ((e.target as Node).isConnected) held.current = null
    },
  }), [])
}
