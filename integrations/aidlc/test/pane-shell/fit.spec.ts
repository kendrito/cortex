/**
 * Fit passes (MASTER-PLAN C.1 row fitNames, fitRight, "jsdom width stubs"): the agent name line is all or
 * nothing ("from X" whole or a glyph, never cut), and the full-screen right column yields in the order of
 * FINAL-DESIGN 3.2 (chat to 200, inspector to its content or 96, then the chat bar, then the Now card cap).
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { fitNames, nameFits, planRightColumn } from '../../src/pane/motion/index.js'
import { installDom } from './helpers.js'

describe('fitNames', () => {
  it('keeps "from X" only when it fits on the role line', () => {
    assert.equal(nameFits({ fromTop: 0, roleTop: 0, scrollWidth: 200, clientWidth: 200 }), true)
    assert.equal(nameFits({ fromTop: 17, roleTop: 0, scrollWidth: 200, clientWidth: 200 }), false, 'wrapped to a second line')
    assert.equal(nameFits({ fromTop: 0, roleTop: 0, scrollWidth: 230, clientWidth: 200 }), false, 'wider than the line')
    assert.equal(nameFits({ fromTop: 2, roleTop: 0, scrollWidth: 201, clientWidth: 200 }), true, '2 px and 1 px tolerances')
  })

  let dom: ReturnType<typeof installDom>
  before(() => { dom = installDom() })
  after(() => { dom.cleanup() })

  function nameLine(width: number, fromWraps: boolean, withFrom = true): HTMLElement {
    const doc = dom.window.document
    const el = doc.createElement('span'); el.className = 'aidlc-who aidlc-nm'
    el.innerHTML = `<span class="aidlc-rn">Tester</span><em>attempt 2</em>${withFrom ? '<span class="aidlc-from">from Test author</span><span class="aidlc-hg"></span>' : ''}`
    const rn = el.firstElementChild as HTMLElement
    const from = el.querySelector<HTMLElement>('.aidlc-from')
    Object.defineProperty(el, 'clientWidth', { value: width, configurable: true })
    Object.defineProperty(el, 'scrollWidth', { get: () => (el.classList.contains('aidlc-short') ? Math.min(width, 150) : 230), configurable: true })
    Object.defineProperty(rn, 'offsetTop', { value: 0, configurable: true })
    if (from) Object.defineProperty(from, 'offsetTop', { value: fromWraps ? 17 : 0, configurable: true })
    doc.body.appendChild(el)
    return el
  }

  it('switches to the handoff glyph when the line is too narrow, and back when it is wide enough', () => {
    const narrow = nameLine(200, false)
    const wide = nameLine(320, false)
    const wrapped = nameLine(320, true)
    const none = nameLine(100, false, false)
    none.classList.add('aidlc-short')
    fitNames(dom.window.document.body)
    assert.ok(narrow.classList.contains('aidlc-short'))
    assert.ok(!wide.classList.contains('aidlc-short'))
    assert.ok(wrapped.classList.contains('aidlc-short'))
    assert.ok(!none.classList.contains('aidlc-short'), 'no "from" part: never short')
  })
})

describe('right column yield order (3.2)', () => {
  const base = { colH: 800, detH: 0, nowNat: 200, inspC: 400, chatMin: false, chatForce: false, busy: false }
  it('room for everything: the chat takes clamp(200, 32 %, 300)', () => {
    const p = planRightColumn(base)
    assert.equal(p.chatH, 256)
    assert.equal(p.squeezed, false)
    assert.equal(p.tight, false)
    assert.equal(p.cap, null)
  })
  it('(1) the chat shrinks toward 200 px before the inspector goes under 160', () => {
    const p = planRightColumn({ ...base, nowNat: 420 })
    assert.equal(p.chatH, 220)       // room 380 - need 160
    assert.ok(p.chatH >= 200)
  })
  it('(2) the inspector shrinks to its own content when that is under 160 px', () => {
    const p = planRightColumn({ ...base, nowNat: 480, inspC: 90 })
    assert.equal(p.chatH, 230)       // room 320 - need 90
    assert.equal(p.tight, false)
  })
  it('(2) otherwise down to 96 px, with the chat at 200', () => {
    const p = planRightColumn({ ...base, nowNat: 480 })
    assert.equal(p.chatH, 200)       // room 320: 320 - 200 >= 96
    assert.equal(p.tight, false)
  })
  it("(3) only then the chat falls to its bar, not as the person's choice", () => {
    const p = planRightColumn({ ...base, nowNat: 560 })
    assert.equal(p.chatH, 46)
    assert.equal(p.squeezed, true)
  })
  it('(3) never while the chat field has focus or a draft, nor after the person reopened it', () => {
    for (const st of [{ busy: true }, { chatForce: true }]) {
      const p = planRightColumn({ ...base, nowNat: 560, ...st })
      assert.equal(p.chatH, 200)
      assert.equal(p.squeezed, false)
      assert.equal(p.tight, true)
      assert.ok(p.cap !== null && p.cap >= 106)
    }
  })
  it('(4) last, the Now card is capped and scrolls inside itself', () => {
    const p = planRightColumn({ ...base, colH: 500, nowNat: 600, busy: true })
    assert.equal(p.tight, true)
    assert.equal(p.cap, 190)         // 500 - 96 - 200, less the card's 14 px padding
    assert.equal(planRightColumn({ ...base, colH: 400, nowNat: 600, busy: true }).cap, 106, 'never under 106 px')
  })
  it("a person's collapse is a 46 px bar at any height; an override is forgotten when the room returns", () => {
    assert.equal(planRightColumn({ ...base, chatMin: true }).chatH, 46)
    assert.equal(planRightColumn({ ...base, chatForce: true }).clearForce, true)
    assert.equal(planRightColumn({ ...base, nowNat: 560, chatForce: true }).clearForce, false)
  })
})
