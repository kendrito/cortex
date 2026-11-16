/**
 * The tab chip shows its whole suffix (FINAL-DESIGN 5.1; L4-av1 found "Kit problem" cut to "Kit proble" by
 * the dock kit's 170px chip cap and the close control's fade; the lv-L4-1-r2 live run found the default
 * two-chip strip still shrinking the chip to 185px, so "Implementation" ran under the fade).
 * The contract: the docked AIDLC chip never shrinks, the strip scrolls; the floating header only lifts the cap.
 * The dock kit owns that fit (requests/A20.md item 27, landed): the chip's root carries `data-dockkit-tab-fit`
 * and the dock kit sheet has three rules for a chip that holds a fit title:
 * - the lift (`max-width:none`) for the strip chip and the floating header title;
 * - the no-shrink (`flex-shrink:0`) for the docked strip chip only, so it always keeps its natural width
 *   (content plus the close room); a short strip scrolls in the dock kit's chip box (wheel scroll, edge fades,
 *   active chip brought into view) while the other chips still shrink to the kit's 80px floor;
 * - the close room: while the strip chip has a close, its title span is padded by the room the close fade takes.
 * The floating header title keeps the dock kit's `flex:0 1 auto` with its 80px floor: its row also holds the
 * 28px dock and close buttons in a panel that resizes down to 220px with its overflow hidden, so a title that
 * could not shrink would push those buttons out of reach (lv-L4-1-r3 review).
 * The client sheet holds none of this (defects H5-1: its own copy of the three rules doubled the close room to
 * 60px): no rule for a dock kit element, no padding and no flex rule for the chip. jsdom has no layout, so a DOM
 * check (jsdom supports `:has`) runs the dock kit's own selectors, read from its sheet, on the structure the
 * dock kit renders around the real chip markup, so a selector that stops matching fails here, not only in a
 * live run. The pixel check (no `data-dockkit-tab-clipped`, the suffix clear of the fade, room 30px, the strip
 * scrolling, the float controls inside a minimum-size float) is the live scenario's and the e2e's
 * (requests/A20.md item 28).
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { chipFor } from '../../src/client/chip.js'
import { TitleView } from '../../src/client/chrome.js'
import * as clientStyles from '../../src/client/styles.js'
import { CLIENT_CSS } from '../../src/client/styles.js'
import { cssRules, declarations, selectorList } from './css.js'

const DOCKKIT = join(process.cwd(), '..', '..', 'packages', 'client', 'ui-dockkit', 'src', 'components')
const read = (name: string): string => readFileSync(join(DOCKKIT, name), 'utf8')

const rules = cssRules(CLIENT_CSS)
const decl = (selector: string, prop: string): string | undefined =>
  rules.filter(r => selectorList(r.selector).includes(selector)).flatMap(r => declarations(r.body)).find(([p]) => p === prop)?.[1]
const sets = (r: { body: string }, ...props: string[]): boolean => declarations(r.body).some(([p]) => props.includes(p))

/** The dock kit sheet's rules for a chip that holds a fit title. */
const kitRules = cssRules(read('dockkit.module.css'))
const FIT = '[data-dockkit-tab-fit]'
const fitRules = kitRules.filter(r => r.selector.includes(FIT))
const one = (what: string, found: { selector: string; body: string }[]): { selector: string; body: string } => {
  assert.equal(found.length, 1, `one dock kit fit rule: ${what}`)
  return found[0]!
}
const liftRule = (): { selector: string; body: string } => one('the lift', fitRules.filter(r => sets(r, 'max-width')))
const shrinkRule = (): { selector: string; body: string } => one('the no-shrink', fitRules.filter(r => sets(r, 'flex', 'flex-shrink')))
const padRule = (): { selector: string; body: string } => one('the close room', fitRules.filter(r => sets(r, 'padding-inline-end')))

describe('the AIDLC tab chip is never cut (FINAL-DESIGN 5.1, L4-av1)', () => {
  it('the chip root declares its natural width to the dock kit (data-dockkit-tab-fit)', () => {
    const html = renderToStaticMarkup(createElement(TitleView, { chip: chipFor(null, true) }))
    assert.match(html, /^<span[^>]*\sdata-aidlc-chip=""[^>]*\sdata-dockkit-tab-fit=""/u)
  })

  it('the client sheet has no rule for a dock kit element and no fit export (H5-1: the room was doubled)', () => {
    assert.deepEqual(rules.filter(r => r.selector.includes('data-dockkit-')).map(r => r.selector), [], 'no client rule keys on a dock kit attribute')
    assert.deepEqual(rules.filter(r => r.selector.includes(':has(')).map(r => r.selector), [], 'no :has() rule in the client sheet')
    assert.ok(!CLIENT_CSS.includes('data-dockkit-'), 'the client sheet never names a dock kit attribute')
    assert.equal('CHIP_FIT_CSS' in clientStyles, false)
    assert.equal('CHIP_CLOSE_ROOM_PX' in clientStyles, false)
  })

  it('the client sheet has no padding rule and no flex rule for the chip', () => {
    const onChip = rules.filter(r => r.selector.includes('[data-aidlc-chip]') || selectorList(r.selector).includes('.cortex-aidlc__title'))
    assert.deepEqual(onChip.map(r => r.selector), ['.cortex-aidlc__title'], 'the chip has one client rule, on its own class')
    for (const r of onChip) {
      const props = declarations(r.body).map(([p]) => p)
      assert.ok(!props.some(p => p.startsWith('padding') || p.startsWith('margin')), `no padding or margin on ${r.selector}`)
      assert.ok(!props.some(p => p === 'flex' || p.startsWith('flex-') || p === 'max-width' || p === 'width'), `no flex or width rule on ${r.selector}`)
    }
    assert.deepEqual(rules.filter(r => sets(r, 'padding-inline-end')).map(r => r.selector), [], 'no end padding anywhere in the client sheet')
  })

  it('the dock kit sheet holds exactly the three fit rules', () => {
    assert.equal(fitRules.length, 3)
    assert.deepEqual(declarations(liftRule().body), [['max-width', 'none']], 'the lift rule only lifts the cap (no shrink change)')
    assert.deepEqual(declarations(shrinkRule().body), [['flex-shrink', '0']])
    assert.deepEqual(declarations(padRule().body).map(([p]) => p), ['padding-inline-end'])
  })

  it('the dock kit lifts the chip cap for the strip chip and the floating header that hold a fit title', () => {
    assert.equal(liftRule().selector, '.tab:has(> .tabTitle [data-dockkit-tab-fit])', 'scoped to the chip holding the fit title; the float title is a .tab too')
  })

  it('only the docked strip chip never shrinks (flex-shrink:0): a short strip scrolls instead of cutting the suffix', () => {
    assert.equal(shrinkRule().selector, '.tab:not(.floatTitle):has(> .tabTitle [data-dockkit-tab-fit])', 'never the floating header')
  })

  it('no fit rule changes the floating header title shrink, so its dock and close stay reachable', () => {
    for (const r of fitRules.filter(x => !x.selector.includes(':not(.floatTitle)'))) {
      assert.ok(!sets(r, 'flex', 'flex-shrink', 'flex-basis', 'min-width', 'width'), `no shrink change on ${r.selector}`)
    }
  })

  it('the dock kit still shrinks the other chips to an 80px floor and scrolls its chip box', () => {
    const kit = cssRules(read('dockkit.module.css'))
    const tab = kit.find(r => selectorList(r.selector).includes('.tab'))
    assert.ok(tab, 'the dock kit .tab rule')
    const td = declarations(tab.body)
    assert.equal(td.find(([p]) => p === 'flex')?.[1], '0 1 auto', 'other chips shrink')
    assert.equal(td.find(([p]) => p === 'min-width')?.[1], '80px', 'to the 80px floor')
    const box = kit.find(r => selectorList(r.selector).includes('.stripTabs'))
    assert.ok(box, 'the dock kit chip box')
    const bd = declarations(box.body)
    assert.equal(bd.find(([p]) => p === 'overflow-x')?.[1], 'auto', 'the chip box scrolls')
    assert.equal(bd.find(([p]) => p === 'min-width')?.[1], '0', 'the chip box itself gives way')
    assert.ok(kit.some(r => r.selector.includes('.stripTabs[data-dockkit-strip-scroll')), 'the chip box fades its hidden sides')
  })

  it('the dock kit floating header title still shrinks (flex 0 1 auto, with the .tab 80px floor)', () => {
    const kit = cssRules(read('dockkit.module.css'))
    const ft = kit.find(r => selectorList(r.selector).includes('.floatTitle'))
    assert.ok(ft, 'the dock kit .floatTitle rule')
    assert.equal(declarations(ft.body).find(([p]) => p === 'flex')?.[1], '0 1 auto', 'the float title shrinks')
    assert.match(read('FloatLayer.tsx'), /className=\{clsx\(css\.tab, css\.floatTitle\)\}/u, 'the float title is also a .tab (80px floor)')
  })

  it("the dock kit pads the title span by the close control's fade, once, so the suffix stays opaque while the close shows", () => {
    const rule = padRule()
    assert.equal(rule.selector, '.tab:not(.floatTitle):has(> .tabTitle [data-dockkit-tab-fit]):has(.tabClose) > .tabTitle', 'the title span of a strip chip that has a close')
    const room = /^(\d+)px$/u.exec(declarations(rule.body)[0]![1])
    assert.ok(room, 'the close room is a px length')
    const active = kitRules.find(r => selectorList(r.selector).includes('.tabActive .tabTitle'))
    assert.ok(active, 'the dock kit fades an active chip title')
    const fade = /calc\(100%\s*-\s*(\d+)px\)/u.exec(declarations(active.body).find(([p]) => p === 'mask-image')?.[1] ?? '')
    assert.ok(fade, 'the fade starts at calc(100% - Npx)')
    assert.equal(Number(room[1]), Number(fade[1]), `the room (${room[1]!}px) is the fade (${fade[1]!}px): the text ends where the fade starts`)
  })

  it('the dock kit still renders the structure the fit rules key on', () => {
    const panel = read('TabPanel.tsx')
    assert.match(panel, /data-dockkit-tab=\{tabId\}/u)
    assert.match(panel, /data-dockkit-tab-close=\{tabId\}/u)
    assert.match(panel, /<TabTitle>/u)
    // the title span is the chip element's direct child (the lift rule's child combinator): no element opens
    // between the chip's data-dockkit-tab attribute and <TabTitle>
    const between = panel.slice(panel.indexOf('data-dockkit-tab={tabId}'), panel.indexOf('<TabTitle>'))
    assert.ok(between.length > 0, 'data-dockkit-tab comes before <TabTitle>')
    assert.doesNotMatch(between, /<(?:[A-Z]\w*|[a-z]+)[\s/>]/u, 'no wrapper element around TabTitle')
    assert.match(read('TabTitle.tsx'), /className=\{css\.tabTitle\} data-dockkit-tab-title\b/u)
    assert.match(panel, /className=\{css\.tabClose\}/u)
    assert.match(read('FloatLayer.tsx'), /data-dockkit-float-title>\s*<TabTitle>/u)
  })

  it('the chip text never wraps', () => {
    assert.equal(decl('.cortex-aidlc__title', 'white-space'), 'nowrap')
  })
})

describe('the dock kit fit selectors on the markup the dock kit renders (jsdom)', () => {
  const req = createRequire(import.meta.url)
  const { JSDOM } = req('jsdom') as { JSDOM: new (html: string) => { window: { document: Document; close(): void } } }
  const lift = liftRule().selector
  const noShrink = shrinkRule().selector
  const pad = padRule().selector
  // the real chip markup, with its longest suffixes (FINAL-DESIGN 5.1)
  const chip = renderToStaticMarkup(createElement(TitleView, { chip: chipFor(null, true) }))
  const close = '<button type="button" class="tabClose" data-dockkit-tab-close="t1" aria-label="Close tab"></button>'
  const title = (inner: string): string => `<span class="tabTitle" data-dockkit-tab-title="">${inner}</span>`
  // TabPanel.tsx: div.tab[data-dockkit-tab] > TabTitle (span.tabTitle[data-dockkit-tab-title]) and the close
  // control after it; FloatLayer.tsx: div.tab.floatTitle[data-dockkit-float-title] > TabTitle, no close
  const html = [
    `<div id="strip" class="tab" data-dockkit-tab="t1">${title(chip)}${close}</div>`,
    `<div id="lone" class="tab" data-dockkit-tab="t2">${title(chip)}</div>`,
    `<div id="float" class="tab floatTitle" data-dockkit-float-title="">${title(chip)}</div>`,
    `<div id="plain" class="tab" data-dockkit-tab="t3">${title('Files')}${close.replace('t1', 't3')}</div>`,
    `<div id="plainfloat" class="tab floatTitle" data-dockkit-float-title="">${title('Files')}</div>`,
    `<div id="wrapped" class="tab" data-dockkit-tab="t4"><span>${title(chip)}</span>${close.replace('t1', 't4')}</div>`,
  ].join('')
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`)
  const doc = dom.window.document
  const byId = (id: string): Element => doc.getElementById(id)!
  const titleIn = (id: string): Element => byId(id).querySelector('[data-dockkit-tab-title]')!
  const ids = (selector: string): string[] => Array.from(doc.querySelectorAll(selector)).map(el => (el.id !== '' ? el.id : el.parentElement!.id)).sort()

  it('renders the real chip markup inside the dock kit title span', () => {
    for (const id of ['strip', 'lone', 'float', 'wrapped']) assert.ok(byId(id).querySelector('[data-dockkit-tab-title] [data-aidlc-chip][data-dockkit-tab-fit] .aidlc-live'), id)
    assert.equal(byId('strip').querySelector('[data-aidlc-chip] .aidlc-live')!.textContent, 'Kit problem')
  })

  it('the lift rule matches exactly the three AIDLC containers: strip chip with and without its close, floating header chip', () => {
    assert.deepEqual(ids(lift), ['float', 'lone', 'strip'])
  })

  it('the no-shrink rule matches exactly the two strip containers and never a floating header title', () => {
    assert.deepEqual(ids(noShrink), ['lone', 'strip'])
    for (const id of ['float', 'plainfloat']) assert.equal(byId(id).matches(noShrink), false, `${id} keeps the dock kit shrink`)
  })

  it('the close room is added once, on the title span, only while the strip chip has its close control', () => {
    assert.equal(titleIn('strip').matches(pad), true, 'strip chip with its close')
    assert.equal(titleIn('lone').matches(pad), false, 'strip chip without a close')
    assert.equal(titleIn('float').matches(pad), false, 'floating header chip (no close there)')
    assert.deepEqual(ids(pad), ['strip'])
    // the chip element inside the padded span matches no padding rule of either sheet
    const chipEl = byId('strip').querySelector('[data-aidlc-chip]')!
    const padders = [...rules, ...fitRules].filter(r => sets(r, 'padding', 'padding-inline', 'padding-inline-end', 'padding-right'))
    assert.deepEqual(padders.filter(r => { try { return chipEl.matches(r.selector) } catch { return false } }).map(r => r.selector), [])
  })

  it('a plain title (no fit chip) matches no fit rule', () => {
    for (const id of ['plain', 'plainfloat']) {
      assert.equal(byId(id).matches(lift), false, `${id}: cap kept`)
      assert.equal(byId(id).matches(noShrink), false, `${id}: shrink kept`)
      assert.equal(titleIn(id).matches(pad), false, `${id}: no padded title`)
    }
  })

  it("the fit depends on the title span being the chip's direct child (guarded by the TabPanel source check)", () => {
    assert.equal(byId('wrapped').matches(lift), false)
    assert.equal(byId('wrapped').matches(noShrink), false)
    dom.window.close()
  })
})
