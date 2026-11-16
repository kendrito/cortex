/**
 * One splitter of the full-screen pane (owner request 2026-11-15, DEVIATIONS row 133; the arithmetic is in
 * `split.ts`). A focusable `role="separator"` with a wide invisible hit area over the column's .5 px line;
 * the 2 px accent line shows on hover, on keyboard focus and while dragging. The owner (`FullShell`) turns
 * the drag distance and the keys into sizes; this component only handles the pointer and the key events.
 *
 * - The pointer is captured on press, so a drag that leaves the splitter keeps going; nothing moves on the
 *   press itself (the panel starts from the size it has). While dragging, text selection is off on the
 *   frame and the cursor stays the resize cursor everywhere.
 * - `aria` holds the value range when the owner knows it in render (the columns); the chat's values come
 *   from the right column's fit pass, which writes them on `elRef` itself.
 */

import { memo, useRef, type KeyboardEvent, type PointerEvent, type MutableRefObject, type ReactElement } from 'react'
import { clsSel, cx } from '../../styles/cls.js'

export type SplitKind = 'plan' | 'side' | 'chat'

export interface SplitterProps {
  kind: SplitKind
  label: string
  /** The id of the panel this splitter sizes. */
  controls: string
  /** Value range in px, when known in render. */
  aria?: { now: number; min: number; max: number }
  /** A press: the owner records the sizes it starts from. */
  begin(): void
  /** The pointer moved `delta` px along the splitter's axis since the press (x for a column, y for the chat). */
  drag(delta: number): void
  /** The press ended (released, cancelled or capture lost): the owner stores the size. */
  end(): void
  /** A key: true when the owner used it. */
  onKey(key: string, shift: boolean): boolean
  /** Double-click: back to the default size. */
  reset(): void
  elRef?: MutableRefObject<HTMLDivElement | null>
}

const DRAG = 'aidlc-drag'

export const Splitter = memo(function Splitter({ kind, label, controls, aria, begin, drag, end, onKey, reset, elRef }: SplitterProps): ReactElement {
  const own = useRef<HTMLDivElement | null>(null)
  const press = useRef<{ id: number; at: number; frame: HTMLElement | null } | null>(null)
  const row = kind === 'chat'
  const setRef = (el: HTMLDivElement | null): void => { own.current = el; if (elRef) elRef.current = el }
  const finish = (): void => {
    const p = press.current
    if (!p) return
    press.current = null
    own.current?.classList.remove(DRAG)
    if (p.frame) { p.frame.style.userSelect = ''; p.frame.style.cursor = '' }
    end()
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || press.current) return
    const el = e.currentTarget
    e.preventDefault()
    try { el.setPointerCapture(e.pointerId) } catch { /* a synthetic event has no active pointer */ }
    const frame = el.closest<HTMLElement>(clsSel('fs'))
    if (frame) { frame.style.userSelect = 'none'; frame.style.cursor = row ? 'row-resize' : 'col-resize' }
    el.classList.add(DRAG)
    press.current = { id: e.pointerId, at: row ? e.clientY : e.clientX, frame }
    begin()
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current
    if (!p || e.pointerId !== p.id) return
    drag((row ? e.clientY : e.clientX) - p.at)
  }
  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current
    if (!p || e.pointerId !== p.id) return
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* already released */ }
    finish()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    if (onKey(e.key, e.shiftKey)) e.preventDefault()
  }
  return (
    <div
      ref={setRef}
      className={cx('fs-split', row ? 'row' : 'col', kind)}
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={aria?.now}
      aria-valuemin={aria?.min}
      aria-valuemax={aria?.max}
      data-window-drag-exclude=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={finish}
      onKeyDown={onKeyDown}
      onDoubleClick={reset}
    />
  )
})
