/**
 * Keyboard and screen reader fixes of adversarial round 1, in a DOM (jsdom):
 * - P6-2a focus rescue: a re-keyed, disabled or unmounted control hands focus to the same control in the
 *   new content, the named alternative, or its box; never to `<body>`; a focus the person moved stays.
 * - P6-3 every toast is spoken: its text goes to a polite live region in the same commit.
 * - P6-4 covered content is inert: the drill-in layer covers the scroll column and the facts bar, the
 *   settings layer covers the whole screen.
 * - P6-5 the fourth Escape step asks the host to leave full screen, never from a text field.
 * - Round 2: focus survives the whole detection strip leaving (R2-2); the toast live region empties when
 *   the toast hides (R2-3).
 * - Round 3: the real pane with the inspector in it: closing a full-screen selection from the keyboard
 *   (the close button, Escape) returns focus to the control that opened it, a pointer close moves no focus
 *   and shows no tooltip (R3-1; the mechanism is the inspector's own, A08c `full/Inspector.tsx`, the pane
 *   adds none); closing the docked layer never focuses a folding copy of its opener (R3-2, the pane's pass).
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, createRef, useRef, type ReactElement } from 'react'
import type { PaneActions, PaneInput, PaneSource } from '../../src/contract/index.js'
import type { PaneUi } from '../../src/pane/model/index.js'
import { escapeStep, initialPaneUi, isTextField } from '../../src/pane/components/shell/actions.js'
import { useKeepFocus } from '../../src/pane/components/shell/focus.js'
import { LEAVE_FULLSCREEN_EVENT, Pane } from '../../src/pane/components/shell/Pane.js'
import { Toast, type ToastHandle } from '../../src/pane/components/shell/Toast.js'
import { fixedSource, sourceAt, spyActions, stepWith } from './helpers.js'

after(() => { env.cleanup() })

const doc = (): Document => env.window.document

function inputAt(query: string): PaneInput {
  const s = sourceAt(query)
  const input = s.source.get()
  s.dispose()
  return input
}

async function mount(input: PaneInput, actions?: Partial<PaneActions>, source: PaneSource = fixedSource(input), initialUi?: Partial<PaneUi>) {
  const { createRoot } = await import('react-dom/client')
  const host = doc().createElement('div'); doc().body.appendChild(host)
  const spy = spyActions(input.snapshot?.rev ?? 1)
  const root = createRoot(host)
  await act(async () => { root.render(<Pane source={source} actions={{ ...spy.actions, ...actions }} initialUi={initialUi} />) })
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const click = async (sel: string): Promise<void> => { await act(async () => { q(sel).dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) }
  const key = async (k: string, target: Element = q('.aidlc-root')): Promise<void> => { await act(async () => { target.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
  const focus = async (sel: string): Promise<HTMLElement> => { const el = q(sel); await act(async () => { el.focus() }); assert.equal(doc().activeElement, el, `${sel} took focus`); return el }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() }
  return { host, q, click, key, focus, unmount, calls: spy.calls }
}

type Mounted = Awaited<ReturnType<typeof mount>>

async function withPane(input: PaneInput, body: (p: Mounted) => Promise<void>, actions?: Partial<PaneActions>): Promise<void> {
  const p = await mount(input, actions)
  try { await body(p) } finally { await p.unmount() }
}

const approvalAt = stepWith('general', i => i.snapshot?.now?.kind === 'approval')
const detectAt = stepWith('translation', i => !!i.snapshot?.detect && !i.snapshot.detect.stopped && i.snapshot.now?.kind !== 'approval')
const paneAt = stepWith('general', i => i.snapshot !== null && i.snapshot.session.active && i.snapshot.workspace.installed)

/* ---------------------------------------------------------------- the rescue hook alone */

function Box({ k, dis = false, show = true, alt }: { k: number; dis?: boolean; show?: boolean; alt?: Record<string, string> }) {
  const ref = useRef<HTMLDivElement>(null)
  useKeepFocus(ref, alt)
  return (
    <div ref={ref} tabIndex={-1} data-box="">
      {show && <button key={k} type="button" data-act="x" disabled={dis}>x</button>}
      <button type="button" data-act="y">y</button>
    </div>
  )
}

describe('focus rescue (P6-2a)', () => {
  async function withBox(body: (render: (el: ReactElement) => Promise<void>, host: HTMLElement) => Promise<void>): Promise<void> {
    const { createRoot } = await import('react-dom/client')
    const host = doc().createElement('div'); doc().body.appendChild(host)
    const outside = doc().createElement('button'); outside.setAttribute('data-outside', ''); doc().body.appendChild(outside)
    const root = createRoot(host)
    try { await body(async el => { await act(async () => { root.render(el) }) }, host) } finally { await act(async () => { root.unmount() }); host.remove(); outside.remove() }
  }
  const x = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-act="x"]')!

  it('a re-keyed control hands focus to the same control in the new content', async () => {
    await withBox(async (render, host) => {
      await render(<Box k={1} />)
      const first = x(host)
      await act(async () => { first.focus() })
      await render(<Box k={2} />)
      assert.notEqual(x(host), first, 'a new element')
      assert.equal(doc().activeElement, x(host))
    })
  })

  it('a disabled control hands focus to its box; a removed one to the named alternative', async () => {
    await withBox(async (render, host) => {
      await render(<Box k={1} />)
      await act(async () => { x(host).focus() })
      await render(<Box k={1} dis />)
      assert.equal(doc().activeElement, host.querySelector('[data-box]'))
    })
    await withBox(async (render, host) => {
      await render(<Box k={1} alt={{ x: 'y' }} />)
      await act(async () => { x(host).focus() })
      await render(<Box k={1} show={false} alt={{ x: 'y' }} />)
      assert.equal(doc().activeElement, host.querySelector('[data-act="y"]'))
    })
  })

  it('a focus the person moved stays where it went', async () => {
    await withBox(async (render, host) => {
      await render(<Box k={1} />)
      await act(async () => { x(host).focus() })
      const outside = doc().querySelector<HTMLButtonElement>('[data-outside]')!
      await act(async () => { outside.focus() })
      await render(<Box k={1} show={false} />)
      assert.equal(doc().activeElement, outside)
    })
    await withBox(async (render, host) => {
      await render(<Box k={1} />)
      await act(async () => { x(host).focus() })
      await act(async () => { x(host).blur() })
      await render(<Box k={1} show={false} />)
      assert.notEqual(doc().activeElement, host.querySelector('[data-box]'), 'a blur by the person is not undone')
    })
  })
})

/* ---------------------------------------------------------------- the rescue in the pane */

describe('focus rescue in the Now card and the detection strip (P6-2a)', () => {
  it('Approve: focus stays in the Now card while the action is in flight', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.focus('[data-act="approve"]')
      await p.click('[data-act="approve"]')
      const now = p.q('[data-aidlc-id="r-now"]')
      const a = doc().activeElement
      assert.ok(a !== null && a !== doc().body && now.contains(a), 'focus is in the Now card')
      const ap = p.host.querySelector<HTMLButtonElement>('[data-act="approve"]')
      if (a !== now) assert.ok(a === ap && !ap.disabled, 'an enabled Approve, or the card itself')
      assert.equal(now.getAttribute('tabindex'), '-1')
    })
  })

  it('Cancel on the note box returns focus to Request changes', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="changes"]')
      await p.focus('[data-act="cancelnote"]')
      await p.click('[data-act="cancelnote"]')
      assert.equal(p.host.querySelector('[data-act="cancelnote"]'), null)
      assert.equal(doc().activeElement, p.q('[data-act="changes"]'))
    })
  })

  it('Stop campaign moves focus to Keep going; Keep going returns it to Stop campaign; Stop keeps it in the strip', async () => {
    await withPane(inputAt(`scn=translation&at=${String(detectAt)}`), async p => {
      const strip = (): HTMLElement => p.q('[data-aidlc-id="r-det"]')
      await p.focus('[data-act="stopask"]')
      const asker = doc().activeElement
      await p.click('[data-act="stopask"]')
      // the ask is new markup: the focused button is gone, never reused as the confirming one
      assert.ok(asker !== null && !asker.isConnected, 'the Stop campaign button that asked is removed')
      assert.notEqual(doc().activeElement, p.host.querySelector('[data-act="stopyes"]'), 'focus never lands on the confirming Stop campaign')
      assert.equal(doc().activeElement, p.q('[data-act="stopno"]'))
      await p.click('[data-act="stopno"]')
      assert.equal(doc().activeElement, p.q('[data-act="stopask"]'))
      assert.equal(p.host.querySelector('[data-act="stopyes"]'), null, 'Keep going leaves no confirming button')
      await p.click('[data-act="stopask"]')
      assert.notEqual(doc().activeElement, p.host.querySelector('[data-act="stopyes"]'), 'a second ask again lands on Keep going')
      assert.equal(doc().activeElement, p.q('[data-act="stopno"]'))
      await p.focus('[data-act="stopyes"]')
      await p.click('[data-act="stopyes"]')
      const a = doc().activeElement
      assert.ok(a !== null && a !== doc().body, 'not dropped to the body')
      assert.ok(strip().contains(a), 'focus stays in the detection strip')
    })
  })
})

describe('focus survives the detection strip leaving (adversarial round 2, R2-2)', () => {
  /** A source the test pushes new inputs into. */
  function pushSource(first: PaneInput): { source: PaneSource; push: (next: PaneInput) => void } {
    let cur = first
    const fns = new Set<() => void>()
    return {
      source: { get: () => cur, subscribe: fn => { fns.add(fn); return () => { fns.delete(fn) } } },
      push: next => { cur = next; for (const fn of Array.from(fns)) fn() },
    }
  }
  const settle = async (): Promise<void> => {
    await act(async () => { await new Promise(r => { env.window.requestAnimationFrame(() => { r(null) }) }) })
    await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
  }
  /** The next input: the campaign passes design (or, without a campaign, the detection goes away). */
  function pastDesign(input: PaneInput): PaneInput {
    const snap = input.snapshot!
    return {
      ...input,
      snapshot: snap.campaign
        ? { ...snap, rev: snap.rev + 1, campaign: { ...snap.campaign, stage: 'running' } }
        : { ...snap, rev: snap.rev + 1, detect: null },
    }
  }

  for (const act0 of ['why', 'stopask'] as const) {
    it(`focus on "${act0 === 'why' ? 'Why' : 'Stop campaign'}" goes to the Now card when the whole strip unmounts, never to the body`, async () => {
      const input = inputAt(`scn=translation&at=${String(detectAt)}`)
      const live = pushSource(input)
      const p = await mount(input, undefined, live.source)
      try {
        await p.focus(`[data-act="${act0}"]`)
        await act(async () => { live.push(pastDesign(input)) })
        await settle()
        assert.equal(p.host.querySelector('.aidlc-detw'), null, 'the strip is gone')
        const a = doc().activeElement
        assert.ok(a !== null && a !== doc().body, 'not dropped to the body')
        // the Now card (a tabIndex -1 section), else the orchestrator row
        const want = p.host.querySelector('[data-aidlc-id="r-now"]') ?? p.q('button.aidlc-orchrow')
        assert.equal(a, want, 'the Now card holds focus')
        assert.ok(p.host.querySelector('[data-aidlc-id="r-now"]'), 'this scenario has a Now card')
      } finally { await p.unmount() }
    })
  }

  it('a focus the person moved out of the strip is left alone when the strip unmounts', async () => {
    const input = inputAt(`scn=translation&at=${String(detectAt)}`)
    const live = pushSource(input)
    const p = await mount(input, undefined, live.source)
    try {
      // the person moved focus out of the strip before it left: nothing moves it
      await p.focus('[data-act="stopask"]')
      // the orchestrator row: outside the strip and not the rescue target, so a wrong rescue would show
      const outside = p.q('button.aidlc-orchrow')
      await act(async () => { outside.focus() })
      await act(async () => { live.push(pastDesign(input)) })
      await settle()
      assert.equal(doc().activeElement, outside, 'focus stays where the person put it')
    } finally { await p.unmount() }
  })
})

/* ---------------------------------------------------------------- toasts are spoken */

describe('toasts reach screen readers (P6-3)', () => {
  it('each show puts its text in a polite live region; the drawn toast is visual only', async () => {
    const { createRoot } = await import('react-dom/client')
    const host = doc().createElement('div'); doc().body.appendChild(host)
    const root = createRoot(host)
    const ref = createRef<ToastHandle>()
    try {
      await act(async () => { root.render(<Toast ref={ref} ms={1000} />) })
      const live = host.querySelector<HTMLElement>('[data-aidlc-id="toast-live"]')
      assert.ok(live, 'the live region is there before the first toast')
      assert.equal(live.getAttribute('aria-live'), 'polite')
      assert.equal(live.getAttribute('role'), 'status')
      assert.equal(live.textContent, '')
      assert.equal(host.querySelector('[data-aidlc-id="toast"]')!.getAttribute('aria-hidden'), 'true')
      await act(async () => { ref.current!.show('Design approved') })
      assert.equal(live.textContent, 'Design approved')
      const first = live.firstElementChild
      await act(async () => { ref.current!.show('Design approved') })
      assert.equal(live.textContent, 'Design approved')
      assert.notEqual(live.firstElementChild, first, 'the same text again is a new node, so it is spoken again')
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  it('the live region holds the text only while the toast shows: no stale result in browse mode (adversarial round 2, R2-3)', async () => {
    const { createRoot } = await import('react-dom/client')
    const host = doc().createElement('div'); doc().body.appendChild(host)
    const root = createRoot(host)
    const ref = createRef<ToastHandle>()
    try {
      await act(async () => { root.render(<Toast ref={ref} ms={20} />) })
      const live = host.querySelector<HTMLElement>('[data-aidlc-id="toast-live"]')!
      await act(async () => { ref.current!.show('Approve failed: the route refused') })
      assert.equal(live.textContent, 'Approve failed: the route refused')
      await act(async () => { await new Promise(r => { setTimeout(r, 60) }) })
      await act(async () => { await new Promise(r => { env.window.requestAnimationFrame(() => { r(null) }) }) })
      assert.ok(!host.querySelector('[data-aidlc-id="toast"]')!.classList.contains('aidlc-on'), 'the toast hid')
      assert.equal(live.textContent, '', 'the old result left the live region with the toast')
      assert.equal(live.childElementCount, 0)
      assert.equal(live.getAttribute('role'), 'status', 'the region itself stays for the next toast')
      // the next toast is spoken as before
      await act(async () => { ref.current!.show('Design approved') })
      assert.equal(live.textContent, 'Design approved')
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  it('an action failure and the setup preview are spoken', async () => {
    const refuse: Partial<PaneActions> = { approve: () => Promise.resolve({ ok: false, code: 'refused', message: 'The approval route refused' }) }
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      await p.click('[data-act="approve"]')
      assert.ok((p.q('[data-aidlc-id="toast-live"]').textContent ?? '').includes('The approval route refused'))
      assert.equal(p.q('[data-aidlc-id="toast-live"]').textContent, p.q('[data-aidlc-id="toast"]').textContent)
    }, refuse)
    await withPane(inputAt('scn=notinit'), async p => {
      await p.click('[data-act="preview"]')
      assert.equal(p.q('[data-aidlc-id="toast-live"]').textContent, 'aidlc/ 2 files, docs/ 1 file')
    })
  })
})

/* ---------------------------------------------------------------- covered content is inert */

describe('covered content is inert (P6-4)', () => {
  it('the drill-in layer makes the scroll column and the facts bar inert while open', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      const scroll = p.q('[data-aidlc-id="r-scroll"]'), fbar = p.q('[data-aidlc-id="r-fbar"]'), layer = p.q('[data-aidlc-id="r-layer"]')
      assert.equal(scroll.hasAttribute('inert'), false)
      await p.click('[data-aidlc-id="r-fbar"] [data-open="log"]')
      assert.equal(layer.hidden, false)
      assert.ok(scroll.hasAttribute('inert') && fbar.hasAttribute('inert'), 'covered')
      assert.equal(layer.hasAttribute('inert'), false)
      await p.key('Escape')
      assert.equal(layer.hidden, true)
      assert.ok(!scroll.hasAttribute('inert') && !fbar.hasAttribute('inert'), 'live again')
    })
  })

  it('the settings layer makes the screen inert while open, not itself, the toast or the live regions', async () => {
    await withPane(inputAt(`scn=general&at=${String(paneAt)}`), async p => {
      const screen = p.q('.aidlc-root > .aidlc-dk')
      await p.click('[data-act="settings"]')
      const layer = p.q('[data-aidlc-id="r-settings"]')
      assert.equal(layer.hidden, false)
      assert.equal(layer.getAttribute('aria-modal'), 'true')
      assert.ok(screen.hasAttribute('inert'), 'the screen under the layer is inert')
      for (const id of ['r-settings', 'toast', 'toast-live', 'live']) assert.equal(p.q(`[data-aidlc-id="${id}"]`).hasAttribute('inert'), false, id)
      await p.key('Escape')
      assert.equal(layer.hidden, true)
      assert.equal(screen.hasAttribute('inert'), false)
    })
  })
})

/* ---------------------------------------------------------------- Escape leaves full screen */

describe('Escape leaves full screen last (P6-5)', () => {
  it('the order ends with full screen, never from a text field and never docked', () => {
    const ui = initialPaneUi(undefined)
    assert.equal(escapeStep(ui, false, { full: true, inField: false }).step, 'fullscreen')
    assert.equal(escapeStep(ui, false, { full: true, inField: true }).step, 'none')
    assert.equal(escapeStep(ui, false, { full: false, inField: false }).step, 'none')
    assert.equal(escapeStep(ui, false).step, 'none')
    assert.equal(escapeStep({ ...ui, sel: 'orch' }, false, { full: true, inField: false }).step, 'selection')
    assert.equal(escapeStep(ui, true, { full: true, inField: false }).step, 'tooltip')
  })

  it('text fields: textareas, text-like inputs and editable content', () => {
    const d = doc()
    const el = (html: string): Element => { const w = d.createElement('div'); w.innerHTML = html; return w.firstElementChild! }
    assert.equal(isTextField(el('<textarea></textarea>')), true)
    assert.equal(isTextField(el('<input>')), true)
    assert.equal(isTextField(el('<input type="search">')), true)
    assert.equal(isTextField(el('<input type="radio">')), false)
    assert.equal(isTextField(el('<button></button>')), false)
    assert.equal(isTextField(null), false)
  })

  it('in full screen the pane root asks the host to leave; from a text field it does not', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}&mode=full`), async p => {
      let n = 0
      const on = (): void => { n++ }
      p.host.addEventListener(LEAVE_FULLSCREEN_EVENT, on, true)
      try {
        const ta = doc().createElement('textarea')
        p.q('.aidlc-root').appendChild(ta)
        await p.key('Escape', ta)
        assert.equal(n, 0, 'not from a text field')
        ta.remove()
        for (let i = 0; i < 3 && n === 0; i++) await p.key('Escape')
        assert.equal(n, 1, 'one request to leave')
      } finally { p.host.removeEventListener(LEAVE_FULLSCREEN_EVENT, on, true) }
    })
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      let n = 0
      const on = (): void => { n++ }
      p.host.addEventListener(LEAVE_FULLSCREEN_EVENT, on, true)
      await p.key('Escape'); await p.key('Escape')
      p.host.removeEventListener(LEAVE_FULLSCREEN_EVENT, on, true)
      assert.equal(n, 0, 'docked: nothing to leave')
    })
  })
})

/* ---------------------------------------------------------------- a closed selection returns focus */

/** Lets a commit the frame gate deferred land (as the R2-2 cases do). */
async function settled(): Promise<void> {
  await act(async () => { await new Promise(r => { env.window.requestAnimationFrame(() => { r(null) }) }) })
  await act(async () => { await new Promise(r => { setTimeout(r, 30) }) })
}

describe('closing a full-screen selection in the real pane (R3-1)', () => {
  const NODE = '[data-aidlc-id="r-nodes"] [data-key="orch"]'
  const CLOSE = '[data-aidlc-id="r-insp"] [data-act="closesel"]'
  // the map is drawn only with a measured box (jsdom measures none): the 1440x900 box of test/pane-full/host.tsx
  const full = (): Promise<Mounted> => {
    const input = inputAt(`scn=general&at=${String(approvalAt)}&mode=full`)
    return mount(input, undefined, fixedSource(input), { paneWidth: 1440, mapBox: { w: 784, h: 800 } })
  }
  const select = async (p: Mounted): Promise<void> => {
    await p.click(NODE)
    await settled()
    assert.ok(p.host.querySelector(CLOSE), 'the details are open')
  }

  it('the close button activated from the keyboard: focus goes back to the map node that opened the details', async () => {
    const p = await full()
    try {
      await select(p)
      await p.focus(CLOSE)
      // a click without a pointer (Enter or Space on the button): detail 0
      await p.click(CLOSE)
      await settled()
      assert.equal(p.host.querySelector(CLOSE), null, 'the details are closed')
      assert.equal(doc().activeElement, p.q(NODE), 'focus is on the opener, not on the body')
    } finally { await p.unmount() }
  })

  it('Escape with focus on the close button: the same; a focus outside the details stays where it is', async () => {
    const p = await full()
    try {
      await select(p)
      const close = await p.focus(CLOSE)
      await p.key('Escape', close)
      await settled()
      assert.equal(p.host.querySelector(CLOSE), null, 'Escape closed the details')
      assert.equal(doc().activeElement, p.q(NODE))
      // focus outside the inspector when the selection closes: nothing moves it
      await select(p)
      const other = doc().createElement('button')
      p.q('.aidlc-root').appendChild(other)
      await act(async () => { other.focus() })
      await p.key('Escape', other)
      await settled()
      assert.equal(p.host.querySelector(CLOSE), null)
      assert.equal(doc().activeElement, other, 'a focus outside the details is left alone')
      other.remove()
    } finally { await p.unmount() }
  })

  it('the close button pressed with the pointer: no focus is moved to the map and no tooltip shows', async () => {
    const p = await full()
    try {
      await select(p)
      const close = await p.focus(CLOSE)
      await act(async () => { close.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true, detail: 1 })) })
      await settled()
      assert.equal(p.host.querySelector(CLOSE), null, 'the details are closed')
      assert.equal(doc().activeElement, doc().body, 'focus is not put on a map node')
      assert.equal(p.host.querySelector('.aidlc-tip.aidlc-on'), null, 'no gates tooltip')
    } finally { await p.unmount() }
  })
})

/* ---------------------------------------------------------------- the docked layer returns focus */

describe('closing the docked layer returns focus to its opener (R3-2)', () => {
  it('a folding copy of the opener, earlier in the pane, is never the target', async () => {
    await withPane(inputAt(`scn=general&at=${String(approvalAt)}`), async p => {
      const root = p.q('.aidlc-root')
      const opener = p.q('[data-aidlc-id="r-fbar"] [data-open="log"]')
      await p.click('[data-aidlc-id="r-fbar"] [data-open="log"]')
      await settled()
      assert.equal(p.q('[data-aidlc-id="r-layer"]').hidden, false, 'the log layer is open')
      // a stand-in for a parked row that is folding out: same target, first in the pane
      const ghost = doc().createElement('button')
      ghost.className = 'aidlc-folding'
      ghost.setAttribute('data-open', 'log')
      root.prepend(ghost)
      await p.key('Escape')
      await settled()
      assert.equal(p.q('[data-aidlc-id="r-layer"]').hidden, true, 'Escape closed the layer')
      const at = doc().activeElement
      assert.notEqual(at, ghost, 'never the folding copy')
      // the first live control that opens the log, in the Tab order; with no other one on the page, the facts bar link
      const live = Array.from(root.querySelectorAll<HTMLElement>('[data-open="log"]')).filter(el => el !== ghost && !el.classList.contains('aidlc-folding') && !el.classList.contains('aidlc-leave') && el.tabIndex >= 0)
      assert.equal(at, live[0], 'focus is on the live opener')
      if (live.length === 1) assert.equal(at, opener, 'the facts bar link')
      ghost.remove()
    })
  })
})
