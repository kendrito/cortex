/**
 * An external store read through the pane's update gate (MASTER-PLAN D.1 "one render per frame";
 * motion/gate.ts; requests/A08a.md items 17 and 20). The mini chat's stores (its interface state and the
 * host's feed) change from outside React events: the bridge's pushes, the stream's chunks, the right
 * column's fit pass (a layout effect), the run dot's effect, a focus request. A plain
 * `useSyncExternalStore` over them would draw each change as its own commit, or synchronously inside the
 * commit that caused it. Here every change is a job for the gate, so whatever changes within one frame is
 * drawn by the pane's one render of that frame.
 *
 * The value React reads is the GATED snapshot: taken by the gate's job right before React's listener runs
 * (as `Pane.tsx` reads its source), never the live store, because React re-reads the snapshot after each
 * commit and a live read would see a change that arrived meanwhile and force a synchronous second commit
 * outside the gate. It is re-read in render only when `deps` change (a new host, the session switched),
 * which is a render the pane makes anyway.
 *
 * Hold (a hidden pane draws nothing new, FINAL-DESIGN 11 item 8): while `held()` is true a change is not
 * taken, only remembered; `resume` subscribes to the end of the hold, which asks the gate for one catch-up
 * job when something was missed.
 *
 * A commit this hook's value took part in is reported to the gate (`committed()`), like the frame-state
 * hooks do, so a commit of the chat's subtree alone closes the frame too.
 */

import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { FrameGate } from '../motion/gate.js'

type Subscribe = (onChange: () => void) => () => void

export interface GatedHold {
  /** True while nothing new may be drawn. */
  held: () => boolean
  /** Subscribes to the end of the hold. */
  resume: Subscribe
}

interface Box<T> { v: T; deps: readonly unknown[]; read: () => T; missed: boolean }

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

export function useGated<T>(gate: FrameGate, subscribe: Subscribe, read: () => T, deps: readonly unknown[], hold?: GatedHold): T {
  const ref = useRef<Box<T> | null>(null)
  let b = ref.current
  if (b === null) { b = { v: read(), deps, read, missed: false }; ref.current = b }
  else if (!sameDeps(b.deps, deps)) { b.v = read(); b.deps = deps; b.missed = false }
  b.read = read
  const box = b
  const get = useCallback((): T => box.v, [box])
  const sub = useCallback((fn: () => void) => {
    // one job per subscription (the gate keeps jobs by identity: many changes in one frame are one job)
    const job = (): void => {
      if (hold?.held() === true) { box.missed = true; return }
      box.v = box.read()
      fn()
    }
    // a change between the render and this subscription had no listener: take it now (React compares
    // after subscribing and draws it once)
    if (hold?.held() !== true) box.v = box.read()
    const off = subscribe(() => { gate.request(job) })
    const offResume = hold ? hold.resume(() => { if (box.missed) { box.missed = false; gate.request(job) } }) : null
    return () => { off(); offResume?.() }
  }, [box, subscribe, gate, hold])
  const v = useSyncExternalStore(sub, get, get)
  useLayoutEffect(() => { gate.committed() }, [gate, v])
  return v
}
