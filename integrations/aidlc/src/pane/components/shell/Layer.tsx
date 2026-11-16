/**
 * The docked drill-in layer (FINAL-DESIGN 3.1, 5.8; mockup renderLayer): Requirements, Agent, Activity,
 * Unit and Module open over the pane body, sliding 24 px from the right and fading (280 ms); focus moves
 * to Back. Back returns focus to the control that opened it (or the orchestrator row). While it slides
 * out it keeps its last content. The content itself is the layers content (A08c), passed as `body`.
 */

import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { PaneView } from '../../model/index.js'
import { aid, cx, idSel } from '../../styles/cls.js'
import { Icon } from './Icon.js'

export interface LayerProps {
  layer: PaneView['layer']
  /** The layer body for the open selection (the layers content), or null. */
  body: ReactNode
  onBack: () => void
}

export const Layer = memo(function Layer({ layer, body, onBack }: LayerProps) {
  const ref = useRef<HTMLDivElement>(null)
  const last = useRef<{ layer: NonNullable<PaneView['layer']>; body: ReactNode } | null>(null)
  if (layer) last.current = { layer, body }
  const shown = layer ? { layer, body } : last.current
  const open = layer !== null
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) {
      const el = ref.current
      const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
      // only while the layer is still open: a Back or Escape before this frame has already returned focus to the opener
      const focus = (): void => { if (el && !el.hidden) el.querySelector<HTMLElement>('[data-act="back"]')?.focus({ preventScroll: true }) }
      wasOpen.current = true
      if (!raf) { focus(); return }
      const id = raf(focus)
      return () => { (globalThis as unknown as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame?.(id) }
    }
    wasOpen.current = open
    return undefined
  }, [open])
  useLayoutEffect(() => { if (!open && ref.current) ref.current.querySelector(idSel('layer-b'))?.scrollTo?.(0, 0) }, [open])
  return (
    <div ref={ref} className={cx('layer')} {...aid('r-layer')} hidden={!open} role="dialog" aria-modal="false" aria-label={shown ? shown.layer.label : undefined}>
      {shown && (
        <>
          <div className={cx('layer-h')}>
            <button type="button" className={cx('iconbtn')} data-act="back" aria-label={shown.layer.back} onClick={onBack}><Icon name="back" size={16} /></button>
            <span className={cx('muted lt')}>{shown.layer.title}</span>
          </div>
          <div className={cx('layer-b')} {...aid('layer-b')} data-window-drag-exclude="">{shown.body}</div>
        </>
      )}
    </div>
  )
})
