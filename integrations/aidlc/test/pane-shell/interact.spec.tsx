/**
 * The shell in a DOM (jsdom): clicks reach the contract actions with the right approval, the note box
 * sends the person's own words, the toast confirms the person's action, "Answer in chat" goes to the
 * host, the layer opens from the facts bar and Escape closes it, the Why popover toggles and closes on an
 * outside click, and the one style sheet is injected once however many panes mount.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, createRef, useRef, type ReactElement } from 'react'
import type { ActionResult, PaneActions, PaneInput, PaneSource } from '../../src/contract/index.js'
import type { PaneUi } from '../../src/pane/model/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { Layer, type LayerProps } from '../../src/pane/components/shell/Layer.js'
import { Toast, type ToastHandle } from '../../src/pane/components/shell/Toast.js'
import { TIP_LEAVE_MS, Tooltip, type TooltipProps, type TooltipView } from '../../src/pane/components/shell/Tooltip.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionContext, useMotion, usePresence } from '../../src/pane/motion/react.js'
import { STYLE_ATTR } from '../../src/pane/styles/index.js'
import { fixedSource, sourceAt, spyActions, stepWith } from './helpers.js'

after(() => { env.cleanup() })

/** Keyed rows through the presence helper, as a lane's agent rows are drawn. */
function PresenceRows({ keys }: { keys: string[] }) {
  const engine = useMotion()
  const box = useRef<HTMLDivElement>(null)
  const rows = usePresence(keys, k => k, box, engine)
  return <div ref={box}>{rows.map(e => <div key={e.key} data-key={e.key} className={e.leaving ? 'aidlc-folding' : undefined}>{e.key}</div>)}</div>
}

function inputAt(query: string): PaneInput {
  const s = sourceAt(query)
  const input = s.source.get()
  s.dispose()
  return input
}

/** A source the test pushes new inputs into. */
function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
  let cur = first
  const fns = new Set<() => void>()
  return {
    source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
    push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
  }
}

/** Types into a controlled field the way a person does (the native setter, then the input event React listens to). */
async function typeInto(el: HTMLTextAreaElement, text: string): Promise<void> {
  const set = Object.getOwnPropertyDescriptor(env.window.HTMLTextAreaElement.prototype, 'value')?.set
  assert.ok(set, 'the textarea value setter')
  await act(async () => { set.call(el, text); el.dispatchEvent(new env.window.Event('input', { bubbles: true })) })
}

async function mount(input: PaneInput, source: PaneSource = fixedSource(input), initialUi?: Partial<PaneUi>, over?: (spy: PaneActions) => Partial<PaneActions>) {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const spy = spyActions(input.snapshot?.rev ?? 1)
  const actions: PaneActions = over ? { ...spy.actions, ...over(spy.actions) } : spy.actions
  const root = createRoot(host)
  await act(async () => { root.render(<Pane source={source} actions={actions} initialUi={initialUi} />) })
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const click = async (sel: string): Promise<void> => { await act(async () => { q(sel).dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) }
  const key = async (k: string): Promise<void> => { await act(async () => { q('.aidlc-root').dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() }
  return { host, q, click, key, unmount, calls: spy.calls }
}

type Mounted = Awaited<ReturnType<typeof mount>>

/** Mounts a pane, runs the body and always unmounts, so a failed assertion never leaves a live pane with timers behind. */
async function withPane(input: PaneInput, body: (p: Mounted) => Promise<void>, initialUi?: Partial<PaneUi>, over?: (spy: PaneActions) => Partial<PaneActions>): Promise<void> {
  const p = await mount(input, fixedSource(input), initialUi, over)
  try { await body(p) } finally { await p.unmount() }
}

const approvalAt = stepWith('general', i => i.snapshot?.now?.kind === 'approval')
const detectAt = stepWith('translation', i => !!i.snapshot?.detect && !i.snapshot.detect.stopped && i.snapshot.now?.kind !== 'approval')

describe('the shell in a DOM', () => {
  it('Approve sends the open design approval, then the toast confirms it', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="approve"]')
      const call = p.calls.find(c => c.name === 'approve')
      assert.ok(call, 'approve was called')
      assert.equal((call.args[0] as { kind: string }).kind, 'design')
      const toast = p.q('[data-aidlc-id="toast"]')
      assert.equal(toast.textContent, 'Design approved')
      assert.ok(toast.classList.contains('aidlc-on'))
    })
  })

  it('Request changes opens the note box; Send posts the note and closes it; Cancel only closes it', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="changes"]')
      const ta = p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]')
      assert.equal(env.window.document.activeElement, ta, 'the note field has focus')
      assert.equal(p.host.querySelector('[data-act="approve"]'), null, 'the buttons give way to the note box')
      assert.equal(ta.maxLength, 2000, 'the field stops at the host note limit')
      const send = p.q<HTMLButtonElement>('[data-act="sendnote"]')
      assert.equal(send.disabled, true, 'Send is off while the field is blank')
      await typeInto(ta, '   ')
      assert.equal(send.disabled, true, 'spaces are blank')
      await p.click('[data-act="sendnote"]')
      assert.equal(p.calls.filter(c => c.name === 'requestChanges').length, 0, 'a blank note is never posted')
      await typeInto(ta, '  Keep the v1 column order  ')
      assert.equal(send.disabled, false)
      await p.click('[data-act="sendnote"]')
      const call = p.calls.find(c => c.name === 'requestChanges')
      assert.ok(call)
      assert.equal(call.args[1], 'Keep the v1 column order')
      assert.equal(p.host.querySelector('[data-aidlc-id="nc-ta"]'), null, 'the box closes on the ok answer')
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'Sent to the planner')
    })
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="changes"]')
      await typeInto(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]'), 'Not this one')
      await p.click('[data-act="cancelnote"]')
      assert.equal(p.calls.filter(c => c.name === 'requestChanges').length, 0)
      assert.ok(p.host.querySelector('[data-act="approve"]'))
      await p.click('[data-act="changes"]')
      assert.equal(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]').value, '', 'Cancel discards the text')
    })
  })

  it('a refused or failed send leaves the note box open with its text and focus in the field (H5-6)', async () => {
    const answers: (() => Promise<ActionResult>)[] = [
      () => Promise.resolve({ ok: false, code: 'note-too-long', message: 'Keep the note under 2000 characters.' }),
      () => Promise.reject(new Error('The connection was lost.')),
    ]
    let sent = 0
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="changes"]')
      await typeInto(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]'), 'Keep the v1 column order')
      for (const message of ['Keep the note under 2000 characters.', 'The connection was lost.']) {
        await p.click('[data-act="sendnote"]')
        await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
        const ta = p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]')
        assert.equal(ta.value, 'Keep the v1 column order', 'the text is still there')
        assert.equal(env.window.document.activeElement, ta, 'focus is in the field')
        assert.equal(p.q('[data-aidlc-id="toast"]').textContent, message)
      }
      assert.equal(sent, 2)
    }, undefined, () => ({ requestChanges: () => { sent++; return answers.shift()!() } }))
  })

  it('during a send the note box waits: the field is read-only, Send and Cancel are off, Cancel does nothing; a refusal keeps the text (R2-8)', async () => {
    let answer: (r: ActionResult) => void = () => undefined
    let sent = 0
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="changes"]')
      await typeInto(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]'), 'Keep the v1 column order')
      await p.click('[data-act="sendnote"]')
      // the click itself (before the frame that draws the buttons off) already holds Cancel
      await p.click('[data-act="cancelnote"]')
      await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
      assert.equal(sent, 1)
      assert.equal(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]').readOnly, true)
      assert.equal(p.q<HTMLButtonElement>('[data-act="sendnote"]').disabled, true)
      assert.equal(p.q<HTMLButtonElement>('[data-act="cancelnote"]').disabled, true)
      await p.click('[data-act="cancelnote"]')
      await p.click('[data-act="sendnote"]')
      assert.equal(sent, 1, 'no second post')
      assert.equal(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]').value, 'Keep the v1 column order', 'Cancel did not empty the note')
      await act(async () => { answer({ ok: false, code: 'closed', message: 'This approval is no longer open.' }); await new Promise(r => { setTimeout(r, 30) }) })
      const ta = p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]')
      assert.equal(ta.value, 'Keep the v1 column order', 'the refused note is still in the field')
      assert.equal(ta.readOnly, false)
      assert.equal(p.q<HTMLButtonElement>('[data-act="sendnote"]').disabled, false)
      assert.equal(p.q<HTMLButtonElement>('[data-act="cancelnote"]').disabled, false)
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'This approval is no longer open.')
      // and now Cancel is the person's again
      await p.click('[data-act="cancelnote"]')
      await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
      assert.equal(p.host.querySelector('[data-aidlc-id="nc-ta"]'), null)
    }, undefined, () => ({ requestChanges: () => { sent++; return new Promise<ActionResult>(r => { answer = r }) } }))
  })

  it('Approve with no approval open says so and posts nothing (R2-10)', async () => {
    const input = inputAt(`scn=general&at=${String(approvalAt)}`)
    assert.ok(input.snapshot)
    const none: PaneInput = { ...input, snapshot: { ...input.snapshot, approvals: [] } }
    await withPane(none, async p => {
      await p.click('[data-act="approve"]')
      assert.equal(p.calls.filter(c => c.name === 'approve').length, 0)
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'This approval is no longer open.')
    })
  })

  it('a failed "Turn on now" shows its sentence; a success (nothing, null, an empty answer) shows no toast; a throw is shown (R2-2, R2-03)', async () => {
    const shown = async (turnOn: () => unknown): Promise<string | null> => {
      let text: string | null = null
      await withPane(inputAt('scn=off'), async p => {
        await p.click('[data-act="turnon"]')
        await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
        text = p.host.querySelector('[data-aidlc-id="toast"]')?.textContent ?? null
      }, undefined, () => ({ turnOn: turnOn as () => void }))
      return text === '' ? null : text
    }
    const failed = 'AIDLC is switched off on the Plugins page. Turn it on there first.'
    assert.equal(await shown(() => failed), failed)
    assert.equal(await shown(() => Promise.resolve(failed)), failed)
    assert.equal(await shown(() => undefined), null)
    assert.equal(await shown(() => Promise.resolve(null)), null)
    assert.equal(await shown(() => ''), null)
    assert.equal(await shown(() => { throw new Error('The plugin could not be reached.') }), 'The plugin could not be reached.')
  })

  it('the layer focuses Back in the next frame only while it is still open, and drops the frame when it closes (R2-11)', async () => {
    const { createRoot } = await import('react-dom/client')
    const g = globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number; cancelAnimationFrame: (id: number) => void }
    const real = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame }
    const queued = new Map<number, () => void>()
    let next = 0
    g.requestAnimationFrame = cb => { queued.set(++next, cb); return next }
    g.cancelAnimationFrame = id => { queued.delete(id) }
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const opener = doc.createElement('button'); doc.body.appendChild(opener)
    const root = createRoot(host)
    const layer = { title: 'Requirements', label: 'Requirements', back: 'Back to the plan' } as unknown as LayerProps['layer']
    const draw = async (l: LayerProps['layer']): Promise<void> => { await act(async () => { root.render(<Layer layer={l} body={null} onBack={() => undefined} />) }) }
    try {
      await draw(null)
      await draw(layer)
      assert.equal(queued.size, 1, 'one frame is waiting')
      const late = [...queued.values()]
      // Back (or Escape) lands before that frame: the layer closes and focus is with the opener again
      opener.focus()
      await draw(null)
      assert.equal(queued.size, 0, 'the frame was cancelled with the close')
      for (const cb of late) cb() // a host that runs it anyway
      assert.equal(doc.activeElement, opener, 'a closed layer never takes the focus')
      // an open that stays open focuses Back
      await draw(layer)
      for (const cb of [...queued.values()]) cb()
      assert.equal(doc.activeElement, host.querySelector('[data-act="back"]'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove(); opener.remove()
      g.requestAnimationFrame = real.raf; g.cancelAnimationFrame = real.caf
    }
  })

  it('the note box belongs to one approval: another approval draws its two buttons and focus stays where it was (R3-2)', async () => {
    const input = inputAt(`scn=general&at=${String(approvalAt)}`)
    assert.ok(input.snapshot && input.snapshot.approvals[0] && input.snapshot.now)
    const first = input.snapshot.approvals[0]
    const other = { ...first, id: `${first.id}-next` }
    const now = { ...input.snapshot.now, key: `${input.snapshot.now.key}-next`, actions: input.snapshot.now.actions.map(x => (x.approval == null ? x : { ...x, approval: other.id })) }
    const later: PaneInput = { ...input, snapshot: { ...input.snapshot, rev: input.snapshot.rev + 1, approvals: [other], now } }
    const src = pushSource(input)
    const p = await mount(input, src.source)
    const outside = env.window.document.createElement('button'); env.window.document.body.appendChild(outside)
    const wait = async (): Promise<void> => { await act(async () => { await new Promise(r => { setTimeout(r, 40) }) }) }
    try {
      await p.click('[data-act="changes"]')
      await wait()
      assert.ok(p.host.querySelector('[data-aidlc-id="nc-ta"]'), 'the note box is open for the first approval')
      // the person goes elsewhere without sending; the approval closes another way and the next one arrives
      outside.focus()
      await act(async () => { src.push(later) })
      await wait()
      assert.equal(p.host.querySelector('[data-aidlc-id="nc-ta"]'), null, 'no note box on the next approval')
      assert.ok(p.host.querySelector('[data-act="approve"]'), 'Approve is drawn')
      assert.ok(p.host.querySelector('[data-act="changes"]'), 'Request changes is drawn')
      assert.equal(env.window.document.activeElement, outside, 'the focus did not move')
      // Request changes on that approval opens its own box
      await p.click('[data-act="changes"]')
      await wait()
      assert.ok(p.host.querySelector('[data-aidlc-id="nc-ta"]'))
    } finally { outside.remove(); await p.unmount() }
  })

  it('a note sent when no approval is open says so and keeps the text (H5-6)', async () => {
    const input = inputAt(`scn=general&at=${String(approvalAt)}`)
    assert.ok(input.snapshot)
    const none: PaneInput = { ...input, snapshot: { ...input.snapshot, approvals: [] } }
    await withPane(none, async p => {
      await p.click('[data-act="changes"]')
      await typeInto(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]'), 'Keep the v1 column order')
      await p.click('[data-act="sendnote"]')
      assert.equal(p.calls.filter(c => c.name === 'requestChanges').length, 0)
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'This approval is no longer open.')
      assert.equal(p.q<HTMLTextAreaElement>('[data-aidlc-id="nc-ta"]').value, 'Keep the v1 column order')
    })
  })

  it('the approve toast follows the approval: a checkpoint, and the evidence of a G-VAL waiver (H5-5, H6-18)', async () => {
    const input = inputAt(`scn=general&at=${String(approvalAt)}`)
    assert.ok(input.snapshot && input.snapshot.approvals[0])
    const first = input.snapshot.approvals[0]
    for (const [patch, words] of [
      [{ kind: 'checkpoint' as const, node: 'plan' }, 'Checkpoint approved'],
      [{ kind: 'checkpoint' as const, node: 'gval', id: 'gval-waiver-r1' }, 'Evidence accepted'],
    ] as const) {
      const a = { ...first, ...patch }
      const now = input.snapshot.now ? { ...input.snapshot.now, actions: input.snapshot.now.actions.map(x => (x.approval === undefined ? x : { ...x, approval: a.id })) } : input.snapshot.now
      await withPane({ ...input, snapshot: { ...input.snapshot, approvals: [a], now } }, async p => {
        await p.click('[data-act="approve"]')
        const call = p.calls.find(c => c.name === 'approve')
        assert.equal((call?.args[0] as { id: string }).id, a.id)
        assert.equal(p.q('[data-aidlc-id="toast"]').textContent, words)
      })
    }
  })

  it('"Check again" toasts "Checking again", not "Resumed"; a second click while it is in flight does nothing (H5-5, H5-10)', async () => {
    const input = inputAt('scn=paused')
    assert.ok(input.snapshot?.now)
    const again: PaneInput = { ...input, snapshot: { ...input.snapshot, now: { ...input.snapshot.now, actions: input.snapshot.now.actions.map(x => (x.id === 'resume' ? { ...x, label: 'Check again' } : x)) } } }
    let calls = 0
    let answer: (r: ActionResult) => void = () => undefined
    await withPane(again, async p => {
      const btn = p.q<HTMLButtonElement>('[data-act="resume"]')
      assert.equal(btn.textContent, 'Check again')
      // two clicks in one task, before any render can disable the button
      await act(async () => {
        btn.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }))
        btn.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true }))
      })
      assert.equal(calls, 1, 'one post')
      await act(async () => { answer({ ok: true, rev: (input.snapshot?.rev ?? 1) + 1 }) })
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'Checking again')
    }, undefined, () => ({ resumeRun: () => { calls++; return new Promise<ActionResult>(r => { answer = r }) } }))
    await withPane(input, async p => {
      await p.click('[data-act="resume"]')
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'Resumed')
    })
  })

  it('a rejected action promise is shown, never swallowed: retry the kit, stop the campaign, set up (H5-16)', async () => {
    const lost = (): Promise<never> => Promise.reject(new Error('The connection was lost.'))
    await withPane(inputAt('scn=kit'), async p => {
      await p.click('[data-act="retry"]')
      await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'The connection was lost.')
    }, undefined, () => ({ retryKit: lost }))
    await withPane(inputAt('scn=notinit'), async p => {
      await p.click('[data-act="preview"]')
      await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, 'The connection was lost.')
    }, undefined, () => ({ setup: () => { throw new Error('The connection was lost.') } }))
  })

  it('Answer in chat goes to the host', async () => {
    await withPane(inputAt('scn=question'), async p => {
      await p.click('[data-act="answer"]')
      assert.ok(p.calls.some(c => c.name === 'answerInChat'))
    })
  })

  it('Resume and Retry the kit call the run routes', async () => {
    await withPane(inputAt('scn=paused'), async a => {
      await a.click('[data-act="resume"]')
      assert.ok(a.calls.some(c => c.name === 'resumeRun'))
    })
    await withPane(inputAt('scn=kit'), async b => {
      await b.click('[data-act="retry"]')
      assert.ok(b.calls.some(c => c.name === 'retryKit'))
      assert.equal(b.q('[data-aidlc-id="toast"]').textContent, 'Retrying the kit')
    })
  })

  it('Retry on "The plan could not be read" re-reads the plan: retryKit, the loading card again, no kit toast', async () => {
    await withPane(inputAt('scn=loading'), async p => {
      assert.ok(p.host.textContent?.includes('The plan could not be read'))
      assert.equal(p.host.querySelector('[data-act="retry"]'), null, 'the mockup button is retryload, not the kit retry')
      await p.click('[data-act="retryload"]')
      assert.ok(p.calls.some(c => c.name === 'retryKit'), 'retryKit was called')
      const toast = p.host.querySelector<HTMLElement>('[data-aidlc-id="toast"]')
      assert.ok(!toast || !toast.classList.contains('aidlc-on'), 'no toast shows')
      assert.notEqual(toast?.textContent ?? '', 'Retrying the kit')
      assert.ok(p.host.textContent?.includes('Reading the plan'), 'back to the loading card')
      assert.equal(p.host.querySelector('[data-act="retryload"]'), null)
    }, { loadFailed: true })
  })

  it('the facts bar opens the Activity layer; Back is focused; Escape closes it', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      const layer = p.q('[data-aidlc-id="r-layer"]')
      assert.equal(layer.hidden, true)
      await p.click('[data-aidlc-id="r-fbar"] [data-open="log"]')
      assert.equal(layer.hidden, false)
      assert.equal(layer.getAttribute('aria-label'), 'Activity details')
      await act(async () => { await new Promise(r => { env.window.requestAnimationFrame(() => { r(null) }) }) })
      assert.equal(env.window.document.activeElement, p.q('[data-act="back"]'))
      await p.key('Escape')
      assert.equal(layer.hidden, true)
    })
  })

  it('Why toggles the popover and an outside click closes it; Stop campaign asks once', async () => {
    await withPane(inputAt(`scn=translation&at=${String(detectAt)}`), async p => {
      await p.click('[data-act="why"]')
      assert.ok(p.host.querySelector('[data-aidlc-id="whypop"]'))
      await p.click('[data-aidlc-id="r-head"]')
      assert.equal(p.host.querySelector('[data-aidlc-id="whypop"]'), null)
      await p.click('[data-act="stopask"]')
      assert.ok(p.host.textContent?.includes('Run this as an ordinary task instead?'))
      await p.click('[data-act="stopyes"]')
      assert.ok(p.calls.some(c => c.name === 'stopCampaign'))
    })
  })

  it('off: Turn on now; not set up: Set up AIDLC and the preview toast', async () => {
    await withPane(inputAt('scn=off'), async off => {
      await off.click('[data-act="turnon"]')
      assert.ok(off.calls.some(c => c.name === 'turnOn'))
    })
    await withPane(inputAt('scn=notinit'), async ns => {
      await ns.click('[data-act="preview"]')
      assert.equal(ns.q('[data-aidlc-id="toast"]').textContent, 'aidlc/ 2 files, docs/ 1 file')
      await ns.click('[data-act="setup"]')
      assert.ok(ns.calls.some(c => c.name === 'setup' && c.args[0] === false))
    })
  })

  it('a hidden tab draws nothing new until it returns, then draws once from the live input (D.1)', async () => {
    const a = inputAt('scn=paused'), b = inputAt('scn=question')
    const hide = (i: PaneInput): PaneInput => ({ ...i, host: { ...i.host, visible: false } })
    const live = pushSource(a)
    const p = await mount(a, live.source)
    // the callback drains the records at microtask time (every act() flushes microtasks), so count them there
    let n = 0
    const mo = new env.window.MutationObserver(r => { n += r.length })
    const changes = (): number => n + mo.takeRecords().length
    try {
      const before = p.host.innerHTML
      mo.observe(p.host, { subtree: true, childList: true, characterData: true, attributes: true })
      await act(async () => { live.push(hide(a)) })
      await act(async () => { live.push(hide(b)) })
      await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
      assert.equal(changes(), 0, 'no DOM change while hidden')
      assert.equal(p.host.innerHTML, before)
      assert.equal(p.host.querySelector('[data-act="answer"]'), null)
      n = 0
      await act(async () => { live.push(b) })
      assert.ok(changes() > 0, 'the return draws the live input')
      assert.notEqual(p.host.innerHTML, before)
      assert.ok(p.q('[data-act="answer"]'))
    } finally { mo.disconnect(); await p.unmount() }
  })

  it('a toast after one that has hidden shows again; a held hide waits for the release', async () => {
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const root = createRoot(host)
    const ref = createRef<ToastHandle>()
    const wait = (ms: number): Promise<void> => act(async () => { await new Promise(r => { setTimeout(r, ms) }) })
    const el = (): HTMLElement => { const t = host.querySelector<HTMLElement>('[data-aidlc-id="toast"]'); assert.ok(t, 'no toast'); return t }
    try {
      await act(async () => { root.render(<Toast ref={ref} ms={15} />) })
      assert.equal(el().classList.contains('aidlc-on'), false)
      await act(async () => { ref.current!.show('Design approved') })
      assert.ok(el().classList.contains('aidlc-on'))
      assert.equal(el().textContent, 'Design approved')
      await wait(40)
      assert.equal(el().classList.contains('aidlc-on'), false, 'the first toast hides')
      await act(async () => { ref.current!.show('Sent to the planner') })
      assert.ok(el().classList.contains('aidlc-on'), 'the second toast shows')
      assert.equal(el().textContent, 'Sent to the planner')
      await wait(40)
      assert.equal(el().classList.contains('aidlc-on'), false)
      // held (hidden tab): a hide that falls due waits for the release
      await act(async () => { ref.current!.show('Resumed'); ref.current!.hold(true) })
      await wait(40)
      assert.ok(el().classList.contains('aidlc-on'), 'held: still drawn')
      await act(async () => { ref.current!.hold(false) })
      assert.equal(el().classList.contains('aidlc-on'), false, 'released: hides')
      await act(async () => { ref.current!.show('Resumed') })
      assert.ok(el().classList.contains('aidlc-on'), 'the same text again shows')
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  /**
   * Mockup hideTip removes only `.on`: the tip keeps its rows and place and fades out over 150 ms. The
   * leaving tip is aria-hidden; its rows and place go when the opacity transition ends (or after the
   * fallback timeout), at once with motion off; a show during the leave draws the new tip at once.
   */
  describe("the map tooltip fades out on hide (mockup hideTip)", () => {
    const tipA: TooltipView = { title: "Task 3 gates", rows: [{ status: "pass", id: "G1", text: "Design" }, { status: "running", id: "G2", text: "Review" }] }
    const tipB: TooltipView = { title: "Task 7 gates", rows: [{ status: "fail", id: "G4", text: "Tests" }] }
    const atA = { left: 40, top: 120 }
    const atB = { left: 300, top: 60 }

    async function withTip(reducedRoot: boolean, body: (p: { el: () => HTMLElement; set: (props: TooltipProps) => Promise<void>; wait: (ms: number) => Promise<void> }) => Promise<void>): Promise<void> {
      const { createRoot } = await import("react-dom/client")
      const doc = env.window.document
      const host = doc.createElement("div"); doc.body.appendChild(host)
      const root = createRoot(host)
      const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
      engine.arm()
      const draw = (props: TooltipProps): ReactElement => (
        <MotionContext.Provider value={engine}>
          <div data-reduced={reducedRoot ? "" : undefined}><Tooltip {...props} /></div>
        </MotionContext.Provider>
      )
      const set = async (props: TooltipProps): Promise<void> => { await act(async () => { root.render(draw(props)) }) }
      const wait = (ms: number): Promise<void> => act(async () => { await new Promise(r => { setTimeout(r, ms) }) })
      const el = (): HTMLElement => { const t = host.querySelector<HTMLElement>("[data-aidlc-id=\"r-tip\"]"); assert.ok(t, "no tip"); return t }
      try {
        await set({ tip: null, at: null, hi: -1 })
        await body({ el, set, wait })
      } finally { await act(async () => { root.unmount() }); host.remove(); engine.gate.dispose() }
    }

    const isEmpty = (t: HTMLElement): boolean => t.childNodes.length === 0 && t.style.left === "" && t.style.top === ""
    const transitionEnd = (t: HTMLElement, prop: string): void => {
      const e = new env.window.Event("transitionend", { bubbles: true })
      Object.defineProperty(e, "propertyName", { value: prop })
      t.dispatchEvent(e)
    }

    it("on hide the rows and place stay without the on class, aria-hidden; transitionend for opacity empties it", async () => {
      await withTip(false, async ({ el, set }) => {
        assert.ok(isEmpty(el()), "nothing shown: the tip is empty with no inline place")
        await set({ tip: tipA, at: atA, hi: 1 })
        assert.ok(el().classList.contains("aidlc-on"))
        assert.equal(el().getAttribute("aria-hidden"), null, "a shown tip is read")
        await set({ tip: null, at: null, hi: -1 })
        const t = el()
        assert.equal(t.classList.contains("aidlc-on"), false, "the leaving tip is not on")
        assert.equal(t.getAttribute("aria-hidden"), "true", "the leaving tip is hidden from screen readers")
        assert.equal(t.querySelectorAll(".aidlc-tl").length, 2, "its rows stay while it fades")
        assert.ok(t.querySelectorAll(".aidlc-tl")[1]!.classList.contains("aidlc-hi"), "the highlight stays")
        assert.equal(t.style.left, "40px"); assert.equal(t.style.top, "120px")
        // a transition of another property, or one bubbling from a child, is not the end of the fade
        await act(async () => { transitionEnd(t, "transform") })
        await act(async () => { transitionEnd(t.querySelector<HTMLElement>(".aidlc-tl")!, "opacity") })
        assert.equal(t.querySelectorAll(".aidlc-tl").length, 2, "another property or a child: still leaving")
        await act(async () => { transitionEnd(t, "opacity") })
        assert.ok(isEmpty(el()), "after the fade the tip is empty with no inline place")
        assert.equal(el().getAttribute("aria-hidden"), null)
        assert.equal(el(), t, "the same element (no remount)")
      })
    })

    it("without a transitionend the fallback timeout empties it", async () => {
      await withTip(false, async ({ el, set, wait }) => {
        await set({ tip: tipA, at: atA, hi: -1 })
        await set({ tip: null, at: null, hi: -1 })
        assert.equal(el().querySelectorAll(".aidlc-tl").length, 2)
        await wait(TIP_LEAVE_MS + 60)
        assert.ok(isEmpty(el()), "emptied by the timeout")
      })
    })

    it("a show during the leave draws the new rows at the new place at once and cancels the clear", async () => {
      await withTip(false, async ({ el, set, wait }) => {
        await set({ tip: tipA, at: atA, hi: -1 })
        await set({ tip: null, at: null, hi: -1 })
        assert.equal(el().getAttribute("aria-hidden"), "true")
        await set({ tip: tipB, at: atB, hi: 0 })
        const t = el()
        assert.ok(t.classList.contains("aidlc-on"))
        assert.equal(t.getAttribute("aria-hidden"), null)
        assert.match(t.textContent ?? "", /^Task 7 gates/u)
        assert.equal(t.querySelectorAll(".aidlc-tl").length, 1)
        assert.equal(t.style.left, "300px"); assert.equal(t.style.top, "60px")
        // the old leave's end and timeout no longer clear anything
        await act(async () => { transitionEnd(t, "opacity") })
        await wait(TIP_LEAVE_MS + 60)
        assert.ok(t.classList.contains("aidlc-on"), "still shown")
        assert.equal(t.querySelectorAll(".aidlc-tl").length, 1, "the new rows stay")
      })
    })

    it("with data-reduced on a root above it the tip empties at once on hide", async () => {
      await withTip(true, async ({ el, set }) => {
        await set({ tip: tipA, at: atA, hi: -1 })
        assert.ok(el().classList.contains("aidlc-on"))
        await set({ tip: null, at: null, hi: -1 })
        assert.ok(isEmpty(el()), "reduced: empty with no inline place in the hide commit")
        assert.equal(el().getAttribute("aria-hidden"), null)
      })
    })
  })

  it("presence rows: every row element has an id of its own, so one key on two elements (an agent folding out of one lane while it grows into another) is two rows (L8)", async () => {
    const { createRoot } = await import("react-dom/client")
    const doc = env.window.document
    const host = doc.createElement("div"); doc.body.appendChild(host)
    const root = createRoot(host)
    const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
    engine.arm()
    // rows have a height here, so a leaving row folds (jsdom lays nothing out)
    const proto = env.window.HTMLElement.prototype
    const had = Object.getOwnPropertyDescriptor(proto, "offsetHeight")
    Object.defineProperty(proto, "offsetHeight", { configurable: true, get: () => 40 })
    const draw = (a: string[], b: string[]): ReactElement => (
      <MotionContext.Provider value={engine}>
        <PresenceRows keys={a} /><PresenceRows keys={b} />
      </MotionContext.Provider>
    )
    try {
      await act(async () => { root.render(draw(["tr3", "tr4"], [])) })
      const tr4 = host.querySelector<HTMLElement>("[data-key=\"tr4\"]")!
      const id4 = tr4.id
      assert.ok(id4, "a drawn row has an id")
      // tr3 moves from the first lane to the second
      await act(async () => { root.render(draw(["tr4"], ["tr3"])) })
      const both = Array.from(host.querySelectorAll<HTMLElement>("[data-key=\"tr3\"]"))
      assert.equal(both.length, 2, "the old row folds while the new one grows in")
      assert.ok(both[0]!.classList.contains("aidlc-folding"))
      assert.ok(both[0]!.id && both[1]!.id && both[0]!.id !== both[1]!.id, `two ids (${both[0]!.id}, ${both[1]!.id})`)
      assert.equal(host.querySelector<HTMLElement>("[data-key=\"tr4\"]"), tr4, "the same element")
      assert.equal(tr4.id, id4, "keeps its id")
    } finally {
      await act(async () => { root.unmount() }); host.remove(); engine.dispose()
      if (had) Object.defineProperty(proto, "offsetHeight", had); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  })

  it('injects one style sheet for any number of panes', async () => {
    await withPane(inputAt('scn=paused'), async () => {
      await withPane(inputAt('scn=kit'), async () => {
        assert.equal(env.window.document.head.querySelectorAll(`style[${STYLE_ATTR}]`).length, 1)
        const css = env.window.document.head.querySelector(`style[${STYLE_ATTR}]`)!.textContent ?? ''
        assert.ok(css.includes('.aidlc-nowc{'))
      })
    })
  })
})
