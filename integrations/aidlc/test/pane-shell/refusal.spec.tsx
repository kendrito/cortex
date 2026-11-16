/**
 * A refused action of the person's own click (requests/A20.md item 37, live scenario L5): the host answers
 * `{ ok: false, code: 'closed', message }` for an approval that is no longer open.
 * - the message shows in the toast and its live region, the button is enabled again and a second click
 *   calls the action again (Approve and Send to the planner);
 * - a click in a pane whose document reports hidden (a covered window on Windows) still shows the refusal
 *   at once: it is never held back for the return;
 * - the toast of a refusal is sticky: past its time it stays until the next click in the pane or a change
 *   of the card (`release`), where an ordinary toast hides after its time; in the pane, a click on another
 *   control and a pushed snapshot with another Now card or other open approvals release it.
 *
 * The pane's toast time is TOAST_MS (3 s): in the pane cases every timer of exactly that delay is held by
 * the test and fired by hand (`toastTime`); every other timer runs as usual.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, createRef } from 'react'
import type { ActionResult, PaneActions, PaneInput, PaneSource } from '../../src/contract/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { Toast, TOAST_MS, type ToastHandle } from '../../src/pane/components/shell/Toast.js'
import { sourceAt, spyActions, stepWith } from './helpers.js'

after(() => { env.cleanup() })

const doc = (): Document => env.window.document
const CLOSED = 'This approval is no longer open.'
const closed = (): Promise<ActionResult> => Promise.resolve({ ok: false, code: 'closed', message: CLOSED })

function inputAt(query: string): PaneInput {
  const s = sourceAt(query)
  const input = s.source.get()
  s.dispose()
  return input
}

const approvalAt = stepWith('general', i => i.snapshot?.now?.kind === 'approval')

/** What the pane releases a refusal on: the Now card key and the open approval ids (Pane.tsx refusalKey). */
const cardKey = (i: PaneInput): string => (i.snapshot ? `${i.snapshot.now?.key ?? ''}|${i.snapshot.approvals.map(a => a.id).join(',')}` : '')

/** The first later step of the scenario whose Now card or open approvals differ from those of `was`. */
function changedAfter(at: number, was: PaneInput): PaneInput {
  for (let n = at + 1; n <= 80; n++) {
    const i = inputAt(`scn=general&at=${String(n)}`)
    if (cardKey(i) !== cardKey(was)) return i
  }
  assert.fail('no later step changes the Now card or the open approvals')
}

/** A source the test pushes new inputs into (a snapshot push of the host). */
function pushSource(first: PaneInput): { source: PaneSource; push: (i: PaneInput) => void } {
  let cur = first
  const subs = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { subs.add(fn); return () => { subs.delete(fn) } } },
    push: i => { cur = i; for (const fn of [...subs]) fn() },
  }
}

/** Holds every timer of exactly TOAST_MS (the toast time) until `fire()`; other timers run as usual. */
function holdToastTimers(): { fire: () => void; restore: () => void } {
  const g = globalThis as Record<string, unknown>
  const realSet = g.setTimeout as typeof setTimeout
  const realClear = g.clearTimeout as typeof clearTimeout
  const held = new Map<object, () => void>()
  g.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== TOAST_MS) return realSet(fn, ms, ...args)
    const h = {}
    held.set(h, () => { fn(...args) })
    return h
  }) as unknown as typeof setTimeout
  g.clearTimeout = ((h?: unknown) => {
    if (typeof h === 'object' && h !== null && held.has(h)) { held.delete(h); return }
    realClear(h as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout
  return {
    fire: () => { const due = [...held.values()]; held.clear(); for (const f of due) f() },
    restore: () => { g.setTimeout = realSet; g.clearTimeout = realClear },
  }
}

/** Lets timers and a few frames run (the update gate draws in the next frame). */
async function frames(ms = 50): Promise<void> {
  await act(async () => { await new Promise(r => { setTimeout(r, ms) }) })
  await act(async () => { await new Promise(r => { env.window.requestAnimationFrame(() => { r(null) }) }) })
}

/** The document reports hidden while on (jsdom: an own getter over the prototype one), with its event. */
function setDocHidden(on: boolean): void {
  const d = doc()
  if (on) Object.defineProperty(d, 'hidden', { configurable: true, get: () => true })
  else Reflect.deleteProperty(d, 'hidden')
  d.dispatchEvent(new env.window.Event('visibilitychange'))
}

interface RefusingPane {
  host: HTMLElement
  q: (sel: string) => HTMLElement
  click: (sel: string) => Promise<void>
  count: (name: string) => number
  /** The input the pane was mounted with (the approval step). */
  input: PaneInput
  /** Pushes a new input from the source (drawn in the next frame, through the update gate). */
  push: (i: PaneInput) => Promise<void>
  /** The toast time passes (fires the held TOAST_MS timers). */
  toastTime: () => Promise<void>
}

async function withRefusingPane(body: (p: RefusingPane) => Promise<void>): Promise<void> {
  assert.ok(approvalAt !== null, 'the scenario has an approval step')
  const input = inputAt(`scn=general&at=${String(approvalAt)}`)
  const spy = spyActions(input.snapshot?.rev ?? 1)
  const counts = new Map<string, number>()
  const bump = (name: string): void => { counts.set(name, (counts.get(name) ?? 0) + 1) }
  const actions: PaneActions = {
    ...spy.actions,
    approve: () => { bump('approve'); return closed() },
    requestChanges: () => { bump('requestChanges'); return closed() },
  }
  const { createRoot } = await import('react-dom/client')
  const host = doc().createElement('div'); doc().body.appendChild(host)
  const timers = holdToastTimers()
  const src = pushSource(input)
  const root = createRoot(host)
  const q = (sel: string): HTMLElement => { const el = host.querySelector<HTMLElement>(sel); assert.ok(el, `no ${sel}`); return el }
  const click = async (sel: string): Promise<void> => { await act(async () => { q(sel).dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) }
  const push = async (i: PaneInput): Promise<void> => { await act(async () => { src.push(i) }) }
  const toastTime = async (): Promise<void> => { await act(async () => { timers.fire() }) }
  try {
    await act(async () => { root.render(<Pane source={src.source} actions={actions} />) })
    await body({ host, q, click, count: n => counts.get(n) ?? 0, input, push, toastTime })
  } finally {
    await act(async () => { setDocHidden(false) })
    await act(async () => { root.unmount() })
    host.remove()
    timers.restore()
  }
}

const live = (q: (sel: string) => HTMLElement): string => q('[data-aidlc-id="toast-live"]').textContent ?? ''
const toastOn = (q: (sel: string) => HTMLElement): boolean => q('[data-aidlc-id="toast"]').classList.contains('aidlc-on')

describe('a refused action of the person (requests/A20.md item 37)', () => {
  it('Approve answered "closed": the message shows, the button is enabled again and a second click approves again', async () => {
    await withRefusingPane(async p => {
      await p.click('[data-act="approve"]')
      await frames()
      assert.equal(p.count('approve'), 1)
      assert.equal(live(p.q), CLOSED, 'the refusal is spoken')
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, CLOSED)
      assert.ok(p.q('[data-aidlc-id="toast"]').classList.contains('aidlc-on'), 'the refusal is drawn')
      const btn = p.q('[data-act="approve"]') as HTMLButtonElement
      assert.equal(btn.disabled, false, 'Approve is enabled again')
      assert.equal(btn.textContent, 'Approve design', 'the button reads as before, not "Approving"')
      await p.click('[data-act="approve"]')
      await frames()
      assert.equal(p.count('approve'), 2, 'the second click reached the host')
      assert.equal(live(p.q), CLOSED)
    })
  })

  it('Send to the planner answered "closed": the message shows and the note can be sent again', async () => {
    await withRefusingPane(async p => {
      await p.click('[data-act="changes"]')
      const set = Object.getOwnPropertyDescriptor(env.window.HTMLTextAreaElement.prototype, 'value')?.set
      assert.ok(set, 'the textarea value setter')
      await act(async () => {
        const ta = p.q('[data-aidlc-id="nc-ta"]')
        set.call(ta, 'Keep the v1 column order')
        ta.dispatchEvent(new env.window.Event('input', { bubbles: true }))
      })
      await p.click('[data-act="sendnote"]')
      await frames()
      assert.equal(p.count('requestChanges'), 1)
      assert.equal(live(p.q), CLOSED)
      // the note is not thrown away (hand-off review H5-6): the box stays open with the text, Send enabled
      const ta = p.q('[data-aidlc-id="nc-ta"]') as HTMLTextAreaElement
      assert.equal(ta.value, 'Keep the v1 column order', 'the refused note is still in the field')
      assert.equal(doc().activeElement, ta, 'focus is in the note field')
      assert.equal((p.q('[data-act="sendnote"]') as HTMLButtonElement).disabled, false, 'Send is enabled again')
      await p.click('[data-act="sendnote"]')
      await frames()
      assert.equal(p.count('requestChanges'), 2, 'the second send reached the host')
      assert.equal(live(p.q), CLOSED)
    })
  })

  it('a click in a pane whose document reports hidden shows the refusal at once, not on the return', async () => {
    await withRefusingPane(async p => {
      await act(async () => { setDocHidden(true) })
      await frames(20)
      await p.click('[data-act="approve"]')
      // no frame waited for: the refusal is drawn by the answer itself
      await act(async () => { await Promise.resolve() })
      assert.equal(p.count('approve'), 1)
      assert.equal(live(p.q), CLOSED, 'the refusal is in the tree while the document reports hidden')
      assert.ok(p.q('[data-aidlc-id="toast"]').classList.contains('aidlc-on'))
      await act(async () => { setDocHidden(false) })
      await frames()
      assert.equal(live(p.q), CLOSED, 'the return keeps the refusal (no older toast replaces it)')
      assert.equal((p.q('[data-act="approve"]') as HTMLButtonElement).disabled, false, 'Approve is enabled again after the return')
    })
  })
})

describe('the pane releases a refusal toast (requests/A20.md item 37)', () => {
  it('past the toast time the refusal stays; a click on another pane control hides it in the next frame', async () => {
    await withRefusingPane(async p => {
      await p.click('[data-act="approve"]')
      await frames()
      assert.ok(toastOn(p.q), 'the refusal is drawn')
      await p.toastTime()
      await frames()
      assert.ok(toastOn(p.q), 'past the toast time the refusal is still drawn')
      assert.equal(live(p.q), CLOSED, 'and still in its live region')
      // another control of the pane: a reference of the approval card (Request changes when the card has none)
      await p.click('[data-act="openref"], [data-act="changes"]')
      await frames()
      assert.ok(!toastOn(p.q), 'the click in the pane hid the refusal')
      assert.equal(live(p.q), '', 'the live region no longer holds it')
    })
  })

  it('a pushed snapshot with another Now card or other open approvals hides it once its time is up', async () => {
    await withRefusingPane(async p => {
      await p.click('[data-act="approve"]')
      await frames()
      assert.ok(toastOn(p.q), 'the refusal is drawn')
      await p.push(changedAfter(approvalAt ?? 0, p.input))
      await frames()
      assert.ok(toastOn(p.q), 'released before its time: still drawn until the toast time is up')
      await p.toastTime()
      await frames()
      assert.ok(!toastOn(p.q), 'the card changed and the time is up: hidden')
      assert.equal(live(p.q), '')
    })
  })

  it('without a click or a change the refusal stays past the toast time', async () => {
    await withRefusingPane(async p => {
      await p.click('[data-act="approve"]')
      await frames()
      await p.toastTime()
      await frames()
      await frames()
      assert.ok(toastOn(p.q), 'nothing released it: still drawn')
      assert.equal(live(p.q), CLOSED)
    })
  })
})

describe('the sticky toast of a refusal', () => {
  async function withToast(body: (t: ToastHandle, on: () => boolean) => Promise<void>): Promise<void> {
    const { createRoot } = await import('react-dom/client')
    const host = doc().createElement('div'); doc().body.appendChild(host)
    const root = createRoot(host)
    const ref = createRef<ToastHandle>()
    try {
      await act(async () => { root.render(<Toast ref={ref} ms={20} />) })
      await body(ref.current!, () => host.querySelector('[data-aidlc-id="toast"]')!.classList.contains('aidlc-on'))
    } finally { await act(async () => { root.unmount() }); host.remove() }
  }

  it('stays past its time until a release, then hides', async () => {
    await withToast(async (t, on) => {
      await act(async () => { t.show(CLOSED, { sticky: true }) })
      await frames(60)
      assert.ok(on(), 'still shown after its time')
      await act(async () => { t.release() })
      await frames(20)
      assert.ok(!on(), 'hidden after the release')
    })
  })

  it('a release before its time still keeps it for the whole time', async () => {
    await withToast(async (t, on) => {
      await act(async () => { t.show(CLOSED, { sticky: true }) })
      await act(async () => { t.release() })
      assert.ok(on(), 'shown right after the release')
      await frames(60)
      assert.ok(!on(), 'hidden once its time is up')
    })
  })

  it('an ordinary toast hides after its time without a release; a new show is not sticky', async () => {
    await withToast(async (t, on) => {
      await act(async () => { t.show(CLOSED, { sticky: true }) })
      await act(async () => { t.show('Design approved') })
      await frames(60)
      assert.ok(!on(), 'the ordinary toast hid after its time')
    })
  })

  it('a "now" show is drawn by the call itself, without a frame', async () => {
    await withToast(async (t, on) => {
      await act(async () => { t.show(CLOSED, { sticky: true, now: true }) })
      assert.ok(on())
    })
  })
})
