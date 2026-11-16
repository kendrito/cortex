/**
 * The living map in a DOM (jsdom), over the general scenario at every full-screen size of the review
 * matrix: the first drawing never animates; afterwards only entering nodes travel (each node enters once,
 * from its origin, with its label hidden until it arrives), a node moves again only when its own place
 * moves (and is then marked as its own re-seat), leaving nodes fade where they are; new edges draw
 * themselves, kept edges do not. Roving focus has one tab stop and follows the arrow keys; a focused node
 * that leaves hands focus to the new tab stop (P6-2); the timeline bars are one tab stop too (P6-10), and a
 * focused bar keeps focus when its lane folds (the same bar drawn again) or hands it to the new stop when
 * it goes (hand-built timeline views); the tooltip
 * follows hover and focus and closes on the shell's Escape event; the hidden tables list what the map and
 * the timeline draw; returning from the timeline moves nothing. An
 * a selection closed from the keyboard returns focus to the node that opened it (R3-1). An
 * activity-only update changes only that agent's node (D.1 render budget).
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, useSyncExternalStore } from 'react'
import type { AgentNode } from '../../src/contract/index.js'
import type { MapNodeView, TimelineLane, TimelineSegment, TimelineView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionContext } from '../../src/pane/motion/react.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { Timeline } from '../../src/pane/components/full/Timeline.js'
import { BOXES, frameAt, stubRects, withFull, type Frame, type Mounted } from './host.js'

after(() => { env.cleanup() })

const NODES = '[data-aidlc-id="r-nodes"] > .aidlc-mn'
const LAST_STEP = 42

function drawn(m: Mounted): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>()
  for (const el of m.qa(NODES)) if (!el.classList.contains('aidlc-leave')) out.set(el.dataset.key!, el)
  return out
}

function placeOf(m: Mounted): Map<string, MapNodeView> {
  return new Map((m.view().map?.nodes ?? []).map(n => [n.key, n]))
}

/** Pushes steps until the map is drawn (the scenario may open before the first snapshot). Returns the step. */
/** A step with reduced motion (leaving nodes go at once). */
function reducedAt(query: string): Frame {
  const f = frameAt(query)
  return { ...f, input: { ...f.input, host: { ...f.input.host, reducedMotion: true } } }
}

async function firstMap(m: Mounted, from: number): Promise<number> {
  let at = from
  while (!m.view().map && at < 12) { at++; await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`)) }
  assert.ok(m.view().map, 'the map is drawn')
  return at
}

describe('the map over the general scenario', () => {
  for (const B of BOXES) {
    it(`${B.name}: the first drawing never animates; afterwards only entering nodes travel`, async () => {
      await withFull(frameAt('scn=general&at=1&mode=full'), { paneWidth: B.paneWidth, mapBox: B.box }, async m => {
        const start = await firstMap(m, 1)
        assert.equal(m.qa('.aidlc-mn.aidlc-arr, .aidlc-mn.aidlc-enter').length, 0, 'nothing travels on the first drawing')
        assert.equal(m.qa('[data-aidlc-id="r-elines"] .aidlc-new').length, 0, 'no edge draws itself on the first drawing')
        let entered = 0
        for (let at = start + 1; at <= LAST_STEP; at++) {
          const before = drawn(m)
          const wasLeaving = new Set(m.qa(`${NODES}.aidlc-leave`).map(el => el.dataset.key!))
          const tf = new Map([...before].map(([k, el]) => [k, el.style.transform]))
          const rs = new Map([...before].map(([k, el]) => [k, el.dataset.aidlcReseat]))
          const was = placeOf(m)
          await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`))
          const now = placeOf(m)
          for (const [k, el] of drawn(m)) {
            const n = now.get(k)!
            const p = was.get(k)
            if (!before.has(k)) {
              if (wasLeaving.has(k)) continue // wanted again while it faded: it comes back in place
              entered++
              assert.ok(el.dataset.aidlcBorn, `${k} records when it entered (step ${String(at)})`)
              const travels = n.kind === 'agent' || n.kind === 'task' || n.kind === 'mod' || n.kind === 'group'
              if (travels) assert.ok(el.classList.contains('aidlc-arr'), `${k} hides its label while it travels (step ${String(at)})`)
              continue
            }
            assert.ok(!el.classList.contains('aidlc-enter'), `${k} never enters twice`)
            if (p && Math.round(p.x) === Math.round(n.x) && Math.round(p.y) === Math.round(n.y)) {
              assert.equal(el.style.transform, tf.get(k), `${k} did not move: its place did not change (step ${String(at)})`)
            } else if (el.style.transform !== tf.get(k)) {
              assert.notEqual(el.dataset.aidlcReseat, rs.get(k), `${k} moved only as its own glide, marked as such (step ${String(at)})`)
            }
          }
          for (const el of m.qa(`${NODES}.aidlc-leave`)) assert.equal(el.tabIndex, -1, 'a leaving node is not a tab stop')
        }
        assert.ok(entered > 3, `nodes entered during the run (${String(entered)})`)
      })
    })
  }

  it("a node is first placed with transitions off, so a layout read made for an earlier node never sends it gliding in from the map corner (parity round 7)", async () => {
    const proto = (globalThis as unknown as { HTMLElement: { prototype: HTMLElement } }).HTMLElement.prototype
    const own = Object.getOwnPropertyDescriptor(proto, 'offsetWidth')
    // the inline transition of each node at the first layout read that sees it placed
    const first = new Map<HTMLElement, string>()
    Object.defineProperty(proto, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement): number {
        if (this.classList.contains('aidlc-mn') && this.style.transform !== '' && !first.has(this)) first.set(this, this.style.transition)
        return own?.get ? (own.get.call(this) as number) : 0
      },
    })
    try {
      await withFull(frameAt('scn=general&at=1&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
        const start = await firstMap(m, 1)
        for (let at = start + 1; at <= 20; at++) await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`))
        const nodes = m.qa(NODES)
        assert.ok(nodes.length > 3, `nodes are drawn (${String(nodes.length)})`)
        for (const el of nodes) {
          assert.equal(first.get(el), 'none', `${el.dataset.key!} was first placed with transitions off`)
          assert.equal(el.style.transition, '', `${el.dataset.key!} has its transitions back`)
        }
      })
    } finally {
      if (own) Object.defineProperty(proto, 'offsetWidth', own)
      else delete (proto as unknown as { offsetWidth?: number }).offsetWidth
    }
  })

  it('every new edge draws itself as it arrives', async () => {
    await withFull(frameAt('scn=general&at=3&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      let drewOnce = false
      for (let at = 4; at <= 20; at++) {
        const keysBefore = new Set(m.view().map!.edges.map(e => e.key))
        await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`))
        const paths = m.qa<SVGPathElement>('[data-aidlc-id="r-elines"] path')
        const newOnes = m.view().map!.edges.filter(e => !keysBefore.has(e.key))
        const drawing = paths.filter(p => p.classList.contains('aidlc-new'))
        if (newOnes.length) { drewOnce = true; assert.ok(drawing.length >= newOnes.length, `step ${String(at)}: every new edge draws itself`) }
      }
      assert.ok(drewOnce, 'edges arrived during the run')
    })
  })

  it('ghost stations before the plan exists, with the sentence beside the middle one; they leave first, fast', async () => {
    await withFull(frameAt('scn=general&at=1&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const start = await firstMap(m, 1)
      const hasGhosts = (): boolean => m.view().map!.nodes.some(n => n.kind === 'ghost')
      assert.ok(hasGhosts(), `ghost stations at step ${String(start)}`)
      const ghosts = m.qa(`${NODES}.aidlc-n-ghost`)
      assert.equal(ghosts.length, 3)
      assert.ok(ghosts.every(g => g.getAttribute('aria-hidden') === 'true' && g.tagName === 'DIV'))
      assert.equal(ghosts.filter(g => g.textContent === 'Tasks appear here once the plan is written.').length, 1)
      for (let at = start + 1; at <= 30 && hasGhosts(); at++) await m.push(frameAt(`scn=general&at=${String(at)}&mode=full`))
      assert.ok(!hasGhosts(), 'the plan arrived')
      const leaving = m.qa(`${NODES}.aidlc-n-ghost.aidlc-leave`)
      assert.equal(leaving.length, 3, 'the ghosts fade out')
      assert.ok(leaving.every(g => g.classList.contains('aidlc-fast')), 'placeholders leave fast (150 ms)')
      for (const st of m.qa(`${NODES}.aidlc-n-st.aidlc-arr`)) assert.equal(st.style.transitionDelay, '150ms', 'a station arriving with them waits for the ghosts to leave')
    })
  })
})

describe('roving focus, selection and the tooltip', () => {
  it('one tab stop; arrow keys move to the nearest node that way; Home goes back; a click selects', async () => {
    const restore = stubRects()
    try {
      await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
        const stops = () => m.qa<HTMLButtonElement>(`${NODES}`).filter(el => el.tabIndex === 0)
        assert.equal(stops().length, 1)
        const orch = m.q<HTMLButtonElement>(`${NODES}[data-key="orch"]`)
        assert.equal(stops()[0], orch)
        await act(async () => { orch.focus() })
        await m.key(orch, 'ArrowRight')
        const moved = env.window.document.activeElement as HTMLElement
        assert.notEqual(moved, orch)
        assert.ok(moved.dataset.key?.startsWith('s:') || moved.dataset.key?.startsWith('g:'), `Right from the orchestrator reaches a station (${String(moved.dataset.key)})`)
        assert.equal(stops().length, 1)
        assert.equal(stops()[0], moved)
        await m.key(moved, 'ArrowDown')
        const down = env.window.document.activeElement as HTMLElement
        await m.key(down, 'Home')
        assert.equal(env.window.document.activeElement, orch)
        assert.equal(stops()[0], orch)
        // a click on a station selects its task in the inspector, marks it, and makes it the tab stop
        const st = m.qa<HTMLButtonElement>(`${NODES}.aidlc-n-st`).find(el => el.dataset.sel?.startsWith('task:'))!
        await m.click(st)
        assert.equal(m.ui().sel, st.dataset.sel)
        assert.ok(m.q(`${NODES}[data-key="${st.dataset.key!}"]`).classList.contains('aidlc-sel'))
        assert.equal(stops()[0]?.dataset.key, st.dataset.key)
        assert.ok(m.q('[data-aidlc-id="r-insp"] .aidlc-dt-title'), 'the inspector shows the task')
        await m.click('[data-act="closesel"]')
        assert.equal(m.ui().sel, null)
        assert.ok(m.q('[data-aidlc-id="r-insp"] [data-flip="I:h-recent"]'), 'the default view is back')
      })
    } finally { restore() }
  })

  it("closing the details from the keyboard returns focus to the node that opened them, never the page (R3-1)", async () => {
    const restore = stubRects()
    try {
      await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
        const doc = env.window.document
        const st = m.qa<HTMLButtonElement>(`${NODES}.aidlc-n-st`).find(el => el.dataset.sel?.startsWith('task:'))!
        const key = st.dataset.key!
        const node = (): HTMLButtonElement => m.q<HTMLButtonElement>(`${NODES}[data-key="${key}"]`)
        const closeBtn = (): HTMLButtonElement => m.q<HTMLButtonElement>('[data-act="closesel"]')
        // keyboard: Enter on the node opens it, Tab reaches the close button, Enter closes
        await act(async () => { node().focus() })
        await m.click(node())
        assert.equal(m.ui().sel, st.dataset.sel)
        await act(async () => { closeBtn().focus() })
        assert.equal(doc.activeElement, closeBtn())
        await m.click(closeBtn())
        assert.equal(m.ui().sel, null)
        assert.notEqual(doc.activeElement, doc.body, 'focus never falls to the page')
        assert.equal(doc.activeElement, node(), 'focus is back on the node that opened the details')
        assert.equal(node().tabIndex, 0, 'which is the map tab stop')
        // focus the person kept outside the inspector is not moved by a close
        await m.click(node())
        assert.equal(doc.activeElement, node())
        await m.click(closeBtn())
        assert.equal(m.ui().sel, null)
        assert.equal(doc.activeElement, node())
        // a pointer click on the close button moves no focus (a focused station would show its gates tip)
        await m.click(node())
        await act(async () => { closeBtn().focus() })
        const btn = closeBtn()
        await act(async () => { btn.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true, detail: 1 })) })
        assert.equal(m.ui().sel, null)
        assert.equal(doc.activeElement, doc.body)
        // the node that opened them is no longer the map tab stop (Home moved it to the orchestrator):
        // focus goes to a control in the Tab order (another control that opens the task, else the map tab stop)
        await act(async () => { node().focus() })
        await m.click(node())
        await m.key(node(), 'Home')
        const orch = m.q<HTMLButtonElement>(`${NODES}[data-key="orch"]`)
        assert.equal(doc.activeElement, orch)
        assert.equal(node().tabIndex, -1)
        await act(async () => { closeBtn().focus() })
        await m.click(closeBtn())
        const back = doc.activeElement as HTMLElement
        assert.notEqual(back, doc.body, 'focus never falls to the page')
        assert.notEqual(back, node())
        assert.equal(back.tabIndex, 0, 'focus lands on a control in the Tab order')
        assert.ok(back === orch || back.dataset.open === st.dataset.sel)
        // Home on the orchestrator itself keeps it the one tab stop
        await act(async () => { orch.focus() })
        await m.key(orch, 'Home')
        assert.equal(doc.activeElement, orch)
        const stops = m.qa<HTMLButtonElement>(NODES).filter(el => el.tabIndex === 0)
        assert.equal(stops.length, 1)
        assert.equal(stops[0], orch)
      })
    } finally { restore() }
  })

  it("focusing a task station shows its eight gates; the shell Escape event hides it", async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const tip = m.q('[data-aidlc-id="r-tip"]')
      assert.ok(!tip.classList.contains('aidlc-on'))
      const st = m.qa<HTMLButtonElement>(`${NODES}.aidlc-n-st`).find(el => el.dataset.sel?.startsWith('task:'))!
      await act(async () => { st.focus() })
      assert.ok(tip.classList.contains('aidlc-on'))
      assert.equal(tip.querySelectorAll('.aidlc-tl').length, 8)
      assert.match(tip.textContent ?? '', /^Task \d+ gates/u)
      await act(async () => { m.q('.aidlc-root').dispatchEvent(new env.window.CustomEvent('aidlc-hide-tip')) })
      assert.ok(!tip.classList.contains('aidlc-on'))
      // hovering a ring segment highlights its line
      const seg = st.querySelector('path[data-g="3"]')!
      await act(async () => { seg.dispatchEvent(new env.window.MouseEvent('mouseover', { bubbles: true })) })
      assert.ok(tip.classList.contains('aidlc-on'))
      assert.ok(tip.querySelectorAll('.aidlc-tl')[3]!.classList.contains('aidlc-hi'))
    })
  })

  for (const reduced of [false, true]) {
    it(`a focused node that leaves hands focus to the new tab stop, never to the page (${reduced ? 'motion off: removed at once' : 'motion on: it fades'})`, async () => {
      const at = (n: number): Frame => (reduced ? reducedAt : frameAt)(`scn=general&at=${String(n)}&mode=full`)
      await withFull(at(20), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
        await firstMap(m, 20)
        const doc = env.window.document
        const agents = `${NODES}.aidlc-n-ag:not(.aidlc-leave)`
        let rescued = 0
        for (let step = 21; step <= LAST_STEP; step++) {
          // hold focus on an agent node, a finished one first (those are the ones that fold away)
          const cur = doc.activeElement as HTMLElement | null
          if (!cur || !cur.matches(agents)) {
            const pick = m.qa<HTMLButtonElement>(`${agents}.aidlc-linger`)[0] ?? m.qa<HTMLButtonElement>(agents)[0]
            if (pick) await act(async () => { pick.focus() })
          }
          const held = doc.activeElement as HTMLElement | null
          const key = held?.matches(agents) ? held.dataset.key! : null
          await m.push(at(step))
          if (key === null) continue
          const wanted = new Set(m.view().map!.nodes.filter(n => n.kind !== 'ghost').map(n => n.key))
          if (wanted.has(key)) {
            assert.equal(doc.activeElement, held, `step ${String(step)}: a node that stays keeps focus`)
            continue
          }
          rescued++
          const now = doc.activeElement as HTMLElement
          assert.notEqual(now, doc.body, `step ${String(step)}: focus did not drop to the page when ${key} left`)
          assert.ok(m.q('[data-aidlc-id="r-map"]').contains(now), 'focus stays in the map')
          assert.equal(now.dataset.key, 'orch', 'the new tab stop is the orchestrator')
          assert.equal(now.tabIndex, 0, 'and it is the one tab stop')
          assert.ok(!now.classList.contains('aidlc-leave'))
          assert.equal(m.qa<HTMLButtonElement>(NODES).filter(el => el.tabIndex === 0).length, 1)
        }
        assert.ok(rescued > 0, 'a focused agent node left during the run')
      })
    })
  }

  it("focus moved away from the map on purpose is never pulled back", async () => {
    await withFull(reducedAt('scn=general&at=20&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      await firstMap(m, 20)
      const doc = env.window.document
      const outside = doc.createElement('button'); doc.body.appendChild(outside)
      try {
        const ag = m.qa<HTMLButtonElement>(`${NODES}.aidlc-n-ag`)[0]!
        await act(async () => { ag.focus() })
        await act(async () => { outside.focus() })
        for (let step = 21; step <= LAST_STEP; step++) {
          await m.push(reducedAt(`scn=general&at=${String(step)}&mode=full`))
          assert.equal(doc.activeElement, outside, `step ${String(step)}: focus stays where the person put it`)
        }
      } finally { outside.remove() }
    })
  })
})

describe('hidden tables and the timeline', () => {
  it("the map table lists every agent on it; the timeline table every bar; going back moves nothing", async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const table = m.q('[data-aidlc-id="r-maptable"]')
      assert.ok(table.classList.contains('aidlc-sr'))
      const rows = table.querySelectorAll('tbody tr')
      assert.equal(rows.length, m.view().map!.table.rows.length)
      assert.equal(m.view().mapTable, m.view().map!.table, "in the map view the drawn table is the map's own table")
      assert.equal(rows.length, m.view().mapTable!.rows.length)
      assert.ok(rows.length >= m.qa(`${NODES}.aidlc-n-ag`).length, 'every agent node has its row')
      assert.equal(table.querySelector('caption')?.textContent, 'Agents on the map')
      const before = new Map([...drawn(m)].map(([k, el]) => [k, el.style.transform]))
      const placed = placeOf(m)
      assert.equal(m.q('[data-act="view-map"]').getAttribute('aria-pressed'), 'true')
      await m.click('[data-act="view-tl"]')
      assert.equal(m.ui().view, 'timeline')
      assert.equal(m.q('[data-aidlc-id="r-map"]').hidden, true)
      assert.equal(m.q('[data-aidlc-id="r-tl"]').hidden, false)
      // the hidden agents table stays filled under the timeline (mockup render() -> updateMapTable())
      assert.equal(m.view().map, null, 'the map view is not drawn under the timeline')
      const tlTable = m.q('[data-aidlc-id="r-maptable"]')
      const tlRows = tlTable.querySelectorAll('tbody tr')
      assert.ok(m.view().mapTable!.rows.length > 0, 'the model lists agents under the timeline')
      assert.equal(tlRows.length, m.view().mapTable!.rows.length)
      assert.equal(tlTable.querySelector('caption')?.textContent, 'Agents on the map')
      const tl = m.view().timeline!
      assert.equal(m.qa('[data-aidlc-id="tl-table"] tbody tr').length, tl.table.length)
      assert.equal(m.qa('[data-aidlc-id="tl-labels"] .aidlc-tl-lbl').length, tl.lanes.length)
      assert.equal(m.qa('[data-aidlc-id="tl-lanes"] .aidlc-tl-seg').length, tl.segments.length)
      const barStops = m.qa<HTMLButtonElement>('[data-aidlc-id="tl-lanes"] button').filter(b => b.tabIndex === 0)
      assert.equal(barStops.length, 1, 'the bars are one tab stop')
      assert.equal(barStops[0]!.dataset.open, 'orch', "the orchestrator lane holds it until a bar is chosen")
      assert.equal(m.q('[data-aidlc-id="tl-foot"]').textContent, tl.foot)
      assert.equal(m.q('[data-act="view-tl"]').getAttribute('aria-pressed'), 'true')
      await m.click('[data-act="view-map"]')
      assert.equal(m.q('[data-aidlc-id="r-map"]').hidden, false)
      assert.ok(m.view().map, 'the map is drawn again')
      for (const [k, el] of drawn(m)) {
        const n = m.view().map!.nodes.find(x => x.key === k)!
        const old = placed.get(k)
        assert.ok(old, `${k} was on the map before`)
        assert.equal(n.x, old.x); assert.equal(n.y, old.y)
        assert.equal(el.style.transform, before.get(k), `${k} kept its place`)
      }
    })
  })

  it('a bar opens its agent; the orchestrator lane opens the orchestrator', async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box, view: 'timeline' }, async m => {
      const bars = m.qa<HTMLButtonElement>('[data-aidlc-id="tl-lanes"] button')
      const agentBar = bars.find(b => b.dataset.open?.startsWith('agent:'))!
      await m.click(agentBar)
      assert.equal(m.ui().sel, agentBar.dataset.open)
      const orchBar = bars.find(b => b.dataset.open === 'orch')!
      await m.click(orchBar)
      assert.equal(m.ui().sel, 'orch')
    })
  })

  it("keyboard: one tab stop over the bars; arrows move along and across lanes; a click moves the stop", async () => {
    await withFull(frameAt('scn=general&at=24&mode=full'), { paneWidth: 1440, mapBox: BOXES[1]!.box, view: 'timeline' }, async m => {
      const doc = env.window.document
      const group = m.q('[data-aidlc-id="tl-lanes"]')
      assert.equal(group.getAttribute('role'), 'group')
      assert.ok(group.getAttribute('aria-label'), 'the group is named')
      const bars = (): HTMLButtonElement[] => m.qa<HTMLButtonElement>('[data-aidlc-id="tl-lanes"] button')
      const stops = (): HTMLButtonElement[] => bars().filter(b => b.tabIndex === 0)
      const segs = m.view().timeline!.segments
      const laneOf = (b: Element): number => segs.find(s => s.key === (b as HTMLElement).dataset.seg)!.lane
      assert.equal(stops().length, 1)
      const first = stops()[0]!
      assert.equal(laneOf(first), 0, 'the stop starts on the orchestrator lane')
      await act(async () => { first.focus() })
      await m.key(first, 'ArrowDown')
      const down = doc.activeElement as HTMLButtonElement
      assert.notEqual(down, first, 'Down moves to the lane below')
      assert.ok(down.dataset.seg, 'focus is on a bar')
      assert.ok(laneOf(down) > 0)
      assert.equal(stops().length, 1)
      assert.equal(stops()[0], down, 'the stop moved with focus')
      await m.key(down, 'ArrowUp')
      assert.equal(doc.activeElement, first, 'Up comes back to the orchestrator lane')
      // Left and Right stay on the lane; Home goes to its first bar
      const lane1 = segs.filter(s => s.lane === laneOf(down)).sort((a, b) => a.left - b.left)
      if (lane1.length > 1) {
        const firstOf = bars().find(b => b.dataset.seg === lane1[0]!.key)!
        await act(async () => { firstOf.focus() })
        await m.key(firstOf, 'ArrowRight')
        assert.equal((doc.activeElement as HTMLElement).dataset.seg, lane1[1]!.key)
        await m.key(doc.activeElement!, 'Home')
        assert.equal(doc.activeElement, firstOf)
      }
      // Enter or Space on a focused bar is the button click: it opens the agent; a click moves the stop there
      const agentBar = bars().find(b => b.dataset.open?.startsWith('agent:') && b.tabIndex !== 0)!
      await m.click(agentBar)
      assert.equal(m.ui().sel, agentBar.dataset.open)
      assert.equal(stops().length, 1)
      assert.equal(stops()[0], agentBar, 'a click makes the bar the tab stop')
    })
  })
})

/* ------------------------------------------------------------ the timeline focus rescue (hand-built views) */

/** A lane: [agent id or null for the orchestrator, name]. A bar: [key, lane, agent id or null, left %, width %]. */
type LaneDef = readonly [string | null, string]
type BarDef = readonly [string, number, string | null, number, number]

/** A hand-built timeline view: the lanes in order (index = position) and their bars. */
function tlView(lanes: readonly LaneDef[], bars: readonly BarDef[]): TimelineView {
  const ls: TimelineLane[] = lanes.map<TimelineLane>(([agentId, name], index) => ({ index, agentId, name, tone: 'ok', folded: false }))
  const segs: TimelineSegment[] = bars.map<TimelineSegment>(([key, lane, agentId, left, width]) => ({
    key, lane, agentId, t0: left, t1: left + width, left, width, cls: 'done', label: '', fullLabel: '', attempt: 1,
    failed: false, title: key, aria: `bar ${key}`,
  }))
  return {
    D0: 0, D1: 100, now: 100, windowStart: 0, widthFactor: 1, lanes: ls, segments: segs, links: [], folded: 0,
    height: ls.length * 20, nowX: 100, ticks: [], foot: '', table: [],
  }
}

interface TlMounted {
  push(tl: TimelineView): Promise<void>
  bar(key: string): HTMLButtonElement
  stops(): HTMLButtonElement[]
  click(el: Element): Promise<void>
  opened: string[]
}

/** Mounts the timeline view alone (motion engine and pane commands as the full-screen host gives them). */
async function withTimeline(first: TimelineView, body: (t: TlMounted) => Promise<void>): Promise<void> {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  let cur = first
  const fns = new Set<() => void>()
  const subscribe = (fn: () => void): (() => void) => { fns.add(fn); return () => { fns.delete(fn) } }
  const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
  const opened: string[] = []
  const commands = { open: (t: string) => { opened.push(t) }, setUi: () => undefined } as unknown as PaneCommands
  function TlHost() {
    const tl = useSyncExternalStore(subscribe, () => cur)
    return (
      <MotionContext.Provider value={engine}>
        <PaneCommandsContext.Provider value={commands}>
          <div className="aidlc-root"><Timeline tl={tl} hidden={false} /></div>
        </PaneCommandsContext.Provider>
      </MotionContext.Provider>
    )
  }
  const root = createRoot(host)
  await act(async () => { root.render(<TlHost />) })
  const bars = (): HTMLButtonElement[] => Array.from(host.querySelectorAll<HTMLButtonElement>('[data-aidlc-id="tl-lanes"] button[data-seg]'))
  try {
    await body({
      push: async tl => { cur = tl; await act(async () => { for (const fn of Array.from(fns)) fn() }) },
      bar: key => { const b = bars().find(x => x.dataset.seg === key); assert.ok(b, `no bar ${key}`); return b },
      stops: () => bars().filter(b => b.tabIndex === 0),
      click: async el => { await act(async () => { el.dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) },
      opened,
    })
  } finally {
    await act(async () => { root.unmount() })
    host.remove()
    engine.dispose()
  }
}

// four lanes: the orchestrator, then agents a, b and c; agent b has two bars
const TL_FULL = tlView(
  [[null, 'Orchestrator'], ['a', 'Agent a'], ['b', 'Agent b'], ['c', 'Agent c']],
  [['o1', 0, null, 0, 90], ['a1', 1, 'a', 5, 20], ['b1', 2, 'b', 30, 20], ['b2', 2, 'b', 55, 20], ['c1', 3, 'c', 40, 30]],
)
// lane a folded away (it left the window): every later lane moves up one index, the bars keep their keys
const TL_FOLDED = tlView(
  [[null, 'Orchestrator'], ['b', 'Agent b'], ['c', 'Agent c']],
  [['o1', 0, null, 0, 90], ['b1', 1, 'b', 30, 20], ['b2', 1, 'b', 55, 20], ['c1', 2, 'c', 40, 30]],
)
// lane b folded too: bars b1 and b2 are gone, lane c moves up again
const TL_FOLDED2 = tlView(
  [[null, 'Orchestrator'], ['c', 'Agent c']],
  [['o1', 0, null, 0, 90], ['c1', 1, 'c', 40, 30]],
)

describe('the timeline focus rescue (P6-2 over the bars, hand-built views)', () => {
  it("a focused bar that goes hands focus to the new tab stop (the orchestrator bar), never the page", async () => {
    await withTimeline(TL_FULL, async t => {
      const doc = env.window.document
      // chosen with a click (the stop moves there), then focused
      const a1 = t.bar('a1')
      await t.click(a1)
      assert.deepEqual(t.opened, ['agent:a'])
      await act(async () => { a1.focus() })
      assert.equal(doc.activeElement, a1)
      assert.deepEqual(t.stops(), [a1], 'the chosen bar is the one tab stop')
      await t.push(TL_FOLDED)
      assert.equal(a1.isConnected, false, 'the bar went')
      assert.notEqual(doc.activeElement, doc.body, 'focus did not drop to the page')
      assert.equal((doc.activeElement as HTMLElement).dataset.seg, 'o1', 'the new tab stop is the orchestrator bar')
      assert.equal(t.stops().length, 1, 'exactly one tab stop')
      assert.equal(t.stops()[0], doc.activeElement)
      // focused without a click (the stop stays on the orchestrator), then that bar goes as well
      const b2 = t.bar('b2')
      await act(async () => { b2.focus() })
      await t.push(TL_FOLDED2)
      assert.equal(b2.isConnected, false)
      assert.equal((doc.activeElement as HTMLElement).dataset.seg, 'o1', 'focus is on the orchestrator bar again')
      assert.equal(t.stops().length, 1)
      assert.equal(t.stops()[0], doc.activeElement)
    })
  })

  it("a focused bar whose lane moves up when a lane above it folds keeps focus on the same bar drawn again", async () => {
    await withTimeline(TL_FULL, async t => {
      const doc = env.window.document
      // chosen with a click: it is the tab stop
      const b1 = t.bar('b1')
      await t.click(b1)
      await act(async () => { b1.focus() })
      await t.push(TL_FOLDED)
      assert.equal(b1.isConnected, false, 'the bar was drawn again in its new lane (a new element)')
      const now = doc.activeElement as HTMLElement
      assert.notEqual(now, doc.body, 'focus did not drop to the page')
      assert.equal(now.dataset.seg, 'b1', 'focus is on the same bar, drawn again')
      assert.equal(now, t.bar('b1'))
      assert.deepEqual(t.stops(), [t.bar('b1')], 'it is still the one tab stop')
      // focused without a click (not the stop): it keeps focus too, and the stop does not move
      const c1 = t.bar('c1')
      await act(async () => { c1.focus() })
      await t.push(TL_FOLDED2)
      assert.equal(c1.isConnected, false, 'c1 was drawn again in its new lane')
      assert.notEqual(doc.activeElement, doc.body)
      assert.equal((doc.activeElement as HTMLElement).dataset.seg, 'c1', 'focus is on c1 drawn again')
      assert.equal(doc.activeElement, t.bar('c1'))
      assert.deepEqual(t.stops().map(b => b.dataset.seg), ['o1'], 'exactly one tab stop: b1 went, so the orchestrator bar')
    })
  })

  it("focus moved outside the timeline is never pulled back when its lanes fold or its bars go", async () => {
    await withTimeline(TL_FULL, async t => {
      const doc = env.window.document
      const outside = doc.createElement('button'); doc.body.appendChild(outside)
      try {
        const b1 = t.bar('b1')
        await t.click(b1)
        await act(async () => { b1.focus() })
        await act(async () => { outside.focus() })
        await t.push(TL_FOLDED)
        assert.equal(doc.activeElement, outside, 'a fold leaves focus where the person put it')
        await t.push(TL_FOLDED2)
        assert.equal(doc.activeElement, outside, 'a bar that goes leaves focus where the person put it')
        await t.push(TL_FULL)
        assert.equal(doc.activeElement, outside)
      } finally { outside.remove() }
    })
  })
})

/** The agent with this id in the agent tree. */
function findAgent(n: AgentNode | null, id: string): AgentNode | null {
  if (!n) return null
  if (n.id === id) return n
  for (const c of n.children) { const f = findAgent(c, id); if (f) return f }
  return null
}

/** A mutation record in words, for the failure message. */
function what(r: MutationRecord): string {
  const t = r.target as Element
  const el = t.nodeType === 1 ? t : t.parentElement
  const where = el?.closest('[data-key], [data-flip], path')
  const id = where ? (where.getAttribute('data-key') ?? where.getAttribute('data-flip') ?? where.tagName) : '?'
  return `${r.type}${r.attributeName ? ` ${r.attributeName}` : ''} in ${id}`
}

describe('render budget (D.1)', () => {
  it("an activity-only update changes that agent node and nothing else: no other node, no edge, no plan-column row", async () => {
    const f = frameAt('scn=general&at=24&mode=full')
    await withFull(f, { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      // first the same input a moment later (past the 250 ms activity throttle), so time alone moves nothing below
      const later = f.now + 300
      await m.push({ input: structuredClone(f.input), now: later })
      const agents = m.view().map!.nodes.filter((n): n is Extract<MapNodeView, { kind: 'agent' }> => n.kind === 'agent')
      const agent = agents.find(a => a.status === 'running') ?? agents[0]
      assert.ok(agent, 'an agent is on the map')
      const input = structuredClone(f.input)
      const node = findAgent(input.tree, agent.agentId)
      assert.ok(node, 'the agent is in the tree')
      const text = 'Reading the render budget note'
      node.activity = { tool: node.activity?.tool ?? null, text, since: later }
      const own = m.q(`${NODES}[data-key="${agent.key}"]`)
      // the records are delivered to the callback in a microtask inside the async act(), so collect them
      // there and take what is still queued afterwards
      const records: MutationRecord[] = []
      const mo = new env.window.MutationObserver(rs => { records.push(...rs) })
      for (const id of ['r-nodes', 'r-elines', 'r-left']) mo.observe(m.q(`[data-aidlc-id="${id}"]`), { subtree: true, childList: true, attributes: true, characterData: true })
      await m.push({ input, now: later })
      records.push(...mo.takeRecords())
      mo.disconnect()
      const shown = m.view().map!.nodes.find(n => n.key === agent.key)
      assert.equal(shown?.kind === 'agent' ? shown.activity : null, text, 'the model shows the new activity')
      assert.ok(own.isConnected && own.textContent?.includes(text), "the agent's node shows it")
      assert.ok(records.length > 0, 'that node changed')
      assert.deepEqual(records.filter(r => !own.contains(r.target)).map(what), [], "nothing outside that agent's node changed")
    })
  })
})

describe('state colours as text (P6-1)', () => {
  it("a failed agent's activity on the map is drawn in the bad text colour, others in ink-2", async () => {
    const f = frameAt('scn=general&at=24&mode=full')
    await withFull(f, { paneWidth: 1440, mapBox: BOXES[1]!.box }, async m => {
      const agents = m.view().map!.nodes.filter((n): n is Extract<MapNodeView, { kind: 'agent' }> => n.kind === 'agent')
      const agent = agents.find(a => a.status === 'running') ?? agents[0]
      assert.ok(agent, 'an agent is on the map')
      const actOf = (key: string): string => m.q(`${NODES}[data-key="${key}"] .aidlc-act`).getAttribute('style') ?? ''
      assert.match(actOf(agent.key), /(?:^|;)\s*color:\s*var\(--aidlc-ink-2\)/u, 'a working agent: ink-2')
      const later = f.now + 300
      const input = structuredClone(f.input)
      const node = findAgent(input.tree, agent.agentId)
      assert.ok(node, 'the agent is in the tree')
      node.status = 'failed'
      node.endedAt = later
      node.lastError = 'Gate check failed'
      await m.push({ input, now: later })
      const shown = m.view().map!.nodes.find(n => n.key === agent.key)
      assert.equal(shown?.kind === 'agent' ? shown.status : null, 'failed', 'the failed agent stays on the map')
      const style = actOf(agent.key)
      assert.match(style, /(?:^|;)\s*color:\s*var\(--aidlc-bad-text\)/u, 'failed activity text uses the text form')
      assert.doesNotMatch(style, /var\(--aidlc-bad\)/u, 'never the fill token')
    })
  })
})
