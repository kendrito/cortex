/**
 * Detection strip (FINAL-DESIGN 5.5; mockup detectHTML): a slim run-soft strip, never truncated (the
 * sentence wraps; under 400 px the actions get their own row). "Stop campaign" asks once, "Why" opens a
 * small popover of the signals. The parent wraps it in the `r-det` height block, so it grows in and
 * folds out without leaving a hole.
 */

import { memo, useEffect, useId, useRef } from 'react'
import type { DetectView } from '../../model/index.js'
import { clsSel, cx } from '../../styles/cls.js'
import { usePane } from './context.js'
import { useKeepFocus, useLeaveRescue } from './focus.js'
import { Icon } from './Icon.js'

/** "Stop campaign" asks: focus goes to "Keep going"; "Keep going" returns it to "Stop campaign" (P6-2a). */
const DETECT_ALT: Readonly<Record<string, string>> = { stopask: 'stopno', stopno: 'stopask' }

/**
 * The whole strip leaves (adversarial round 2, R2-2: the campaign passes design, the run finishes, the
 * detection turns general): focus held in it goes to the Now card (a `tabIndex -1` section in both
 * layouts), else the orchestrator row, never to the body.
 */
const DETECT_LEAVE: readonly string[] = ['[data-aidlc-id="r-now"]', `button${clsSel('orchrow')}`]

export const DetectStrip = memo(function DetectStrip({ detect }: { detect: DetectView }) {
  const pane = usePane()
  const popId = useId()
  const box = useRef<HTMLDivElement>(null)
  // every branch is the same .detw element (unkeyed: one ref, one set of listeners), so the rescue and the
  // outside click see one box; the inner .detect is keyed by mode, so a branch swap REMOVES its buttons. Without
  // the key React reused them by position: the focused "Stop campaign" (stopask) became the confirming
  // stopyes with the same label, and a second Enter stopped the campaign without the ask (a11y round 2)
  useKeepFocus(box, DETECT_ALT)
  useLeaveRescue(box, DETECT_LEAVE)
  const popOpen = detect.popover !== null
  // a click outside the popover closes it (mockup document click handler)
  useEffect(() => {
    if (!popOpen) return
    const doc = box.current?.ownerDocument
    if (!doc) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Element | null
      if (t && (t.closest('.aidlc-pop') || t.closest('[data-act="why"]'))) return
      pane.setUi({ whyOpen: false })
    }
    doc.addEventListener('click', onDown, true)
    return () => { doc.removeEventListener('click', onDown, true) }
  }, [popOpen, pane])
  const glyph = <span className={cx('gl')}><Icon name="swap" size={16} /></span>
  if (detect.mode === 'stopped') {
    return <div className={cx('detw')} ref={box} tabIndex={-1}><div className={cx('detect')} key={detect.mode} role="status">{glyph}<span className={cx('tx')}>{detect.text}</span></div></div>
  }
  if (detect.mode === 'ask') {
    return (
      <div className={cx('detw')} ref={box} tabIndex={-1}>
        <div className={cx('detect')} key={detect.mode} role="group" aria-label={detect.stop}>
          {glyph}<span className={cx('tx')}>{detect.text}</span>
          <span className={cx('acts')}>
            <button type="button" className={cx('link')} data-act="stopyes" onClick={() => { pane.act('stopyes') }}>{detect.stop}</button>
            <button type="button" className={cx('link')} data-act="stopno" onClick={() => { pane.act('stopno') }}>{detect.keepGoing}</button>
          </span>
        </div>
      </div>
    )
  }
  return (
    <div className={cx('detw')} ref={box} tabIndex={-1}>
      <div className={cx('detect')} key={detect.mode} role="status">
        {glyph}<span className={cx('tx')}><b>{detect.lead}</b> {detect.text}</span>
        <span className={cx('acts')}>
          <button type="button" className={cx('link')} data-act="stopask" onClick={() => { pane.act('stopask') }}>{detect.stop}</button>
          <button type="button" className={cx('link')} data-act="why" aria-expanded={popOpen} aria-controls={popId} onClick={() => { pane.act('why') }}>{detect.why}</button>
        </span>
        {detect.popover && (
          <div className={cx('pop')} id={popId} data-aidlc-id="whypop" role="dialog" aria-label={detect.popover.label}>
            <b className={cx('pt')}>{detect.popover.title}</b>
            <ul>{detect.popover.signals.map((s, i) => <li key={i}>{s}</li>)}</ul>
            <p>{detect.popover.footer}</p>
          </div>
        )}
      </div>
    </div>
  )
})
