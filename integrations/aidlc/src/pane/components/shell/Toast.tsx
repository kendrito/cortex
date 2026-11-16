/**
 * The pane's one toast (FINAL-DESIGN 5.4): it confirms the person's own action ("Design approved",
 * "Sent to the planner"), bottom centre, 3 s. Never for system events.
 *
 * Screen readers (adversarial P6-3): the drawn toast is visual only (`aria-hidden`); its text goes, in the
 * same commit, to its own polite live region (`toast-live`, visually hidden, always in the tree so the
 * first message is spoken too). Each show is a new node there, so the same text shown twice is spoken
 * twice. Action failures, the 10 s "not confirmed" line and the setup preview (the only output of
 * "Preview the files") are toasts, so they are all announced; the merged announcer (agent and run
 * events) stays separate. The region holds the text only while the toast shows (adversarial round 2, R2-3):
 * the polite announcement is queued when the text arrives, and once the toast hides an old action result
 * must not stay in the tree, where browse mode would read it as current. Removing the text is not spoken
 * (a polite region speaks additions and text changes).
 *
 * A refusal of the person's own click (requests/A20.md item 37) is the same toast, shown longer: `sticky`
 * keeps it at least TOAST_MS and then until `release()` (the pane releases on the next click in the pane or
 * when the Now card or the open approvals change), so a refusal the person must act on is not gone in 3 s.
 * `now` draws it at once, outside the frame rule: a covered window on Windows reports `document.hidden`,
 * where no frame callback runs, and the refusal of a click that did arrive must not wait for the return.
 * The mockup has no failure path; FINAL-DESIGN 5.4 keeps one toast, bottom centre, for the person's action.
 */

import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef } from 'react'
import { useFrameState, useMotion } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'

export const TOAST_MS = 3000

/** How one toast is shown (both off by default: 3 s, drawn in the pane's next render). */
export interface ToastShow {
  /** Drawn at once, outside the frame rule (a refusal while the document reports hidden). */
  readonly now?: boolean
  /** Stays at least the toast time, then until the next `release()` (a refusal of the person's click). */
  readonly sticky?: boolean
}

export interface ToastHandle {
  show(message: string, opts?: ToastShow): void
  /** While held (a hidden tab) the toast draws nothing new: a hide that falls due waits for the release. */
  hold(on: boolean): void
  /** The person clicked again or the card changed: a sticky toast hides once its time is up (at once if it is). */
  release(): void
}

export interface ToastProps {
  /** How long a toast stays (default TOAST_MS); tests pass a short one. */
  ms?: number
}

/** `n` counts shows, so the same text shown twice still re-renders; `on` alone says whether it is drawn. */
interface ToastMsg { text: string; n: number; on: boolean }

export const Toast = memo(forwardRef<ToastHandle, ToastProps>(function Toast({ ms = TOAST_MS }, ref) {
  // shows and hides are drawn in the pane's next render (one per frame, MASTER-PLAN D.1)
  const [msg, setMsg] = useFrameState<ToastMsg | null>(useMotion().gate, null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false)
  // the shown toast: its time is up; it is sticky; a release came since it was shown
  const st = useRef({ expired: false, sticky: false, released: false })
  const hide = useCallback(() => { setMsg(m => (m && m.on ? { ...m, on: false } : m)) }, [setMsg])
  // hides when the time is up, the tab is not held and (sticky only) a release came; at most once per show
  const settle = useCallback(() => {
    const s = st.current
    if (!s.expired || held.current || (s.sticky && !s.released)) return
    s.expired = false
    hide()
  }, [hide])
  const show = useCallback((text: string, opts?: ToastShow) => {
    st.current = { expired: false, sticky: opts?.sticky === true, released: false }
    setMsg(m => ({ text, n: (m?.n ?? 0) + 1, on: true }), opts?.now === true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      st.current.expired = true
      settle()
    }, ms)
  }, [settle, ms, setMsg])
  const hold = useCallback((on: boolean) => {
    held.current = on
    if (!on) settle()
  }, [settle])
  const release = useCallback(() => {
    st.current.released = true
    settle()
  }, [settle])
  useImperativeHandle(ref, () => ({ show, hold, release }), [show, hold, release])
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const on = msg !== null && msg.on
  return (
    <>
      <div className={cx('toast', on && 'on')} {...aid('toast')} aria-hidden="true">{msg?.text ?? ''}</div>
      <div className={cx('sr')} {...aid('toast-live')} role="status" aria-live="polite" aria-atomic="true">{on ? <span key={msg.n}>{msg.text}</span> : null}</div>
    </>
  )
}))
