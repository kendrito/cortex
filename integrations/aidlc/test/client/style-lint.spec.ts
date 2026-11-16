/**
 * The pane CSS rules learned upstream (MASTER-PLAN E.4 "Pane CSS rules", #6673, #8126, #7700), over every
 * sheet of `src/pane/styles/**` and the client's own sheet:
 * - hover affordances only inside `@media (hover: hover)` (#6673);
 * - no `:has()` without a subject (#8126);
 * - popovers and the shared tooltip positioned on CSS anchors (#7700), with the recorded exemptions below.
 * The fourth rule (scroll viewports carry `data-window-drag-exclude`, #7642) is checked on rendered markup
 * in drag-exclude.spec.tsx.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SHEETS } from '../../src/pane/styles/index.js'
import { CLIENT_CSS } from '../../src/client/styles.js'
import { cssRules, declarations, selectorList, type CssRule } from './css.js'

const ALL: { name: string; css: string }[] = [...SHEETS, { name: 'client', css: CLIENT_CSS }]
const rulesOf = (css: string): CssRule[] => cssRules(css)

/**
 * Popover classes that keep the mockup's absolute position instead of a CSS anchor, each with its reason
 * and the request that records it (build/requests/A20.md). Remove a line when the class moves to anchors;
 * the last test fails while a listed class is already anchored or gone.
 */
const ANCHOR_EXEMPT: Readonly<Record<string, string>> = {
  pop: 'Why popover: its anchor would be its own containing block (the detection strip), which anchor positioning does not accept (notes/A08a.md item 12); DEVIATIONS line requested (requests/A08a.md item 2, requests/A20.md)',
  tip: 'map gate tooltip: placed in map coordinates by tipPosition (A08a Tooltip, A08c Map); anchors or a DEVIATIONS line requested (requests/A20.md)',
}

describe('hover affordances only inside @media (hover: hover) (#6673)', () => {
  it('every :hover rule sits in a hover media block', () => {
    const bad: string[] = []
    for (const s of ALL) for (const r of rulesOf(s.css)) {
      if (!r.selector.includes(':hover')) continue
      if (!r.at.some(a => /^@media\b[^{]*\(\s*hover\s*:\s*hover\s*\)/u.test(a))) bad.push(`${s.name}: ${r.selector}`)
    }
    assert.deepEqual(bad, [])
  })
})

describe('no :has() without a subject (#8126)', () => {
  it('every :has() is attached to a compound selector', () => {
    const bad: string[] = []
    for (const s of ALL) for (const r of rulesOf(s.css)) {
      for (const sel of selectorList(r.selector)) {
        let i = sel.indexOf(':has(')
        while (i >= 0) {
          const before = i === 0 ? '' : sel[i - 1]!
          if (!/[\w\])*-]/u.test(before)) bad.push(`${s.name}: ${sel}`)
          i = sel.indexOf(':has(', i + 1)
        }
      }
    }
    assert.deepEqual(bad, [])
  })
})

describe('popovers and the shared tooltip on CSS anchors (#7700)', () => {
  const popClass = /\.(pop|tip|popover|tooltip)(?![\w-])|\[popover\]/u

  function anchorState(): Map<string, boolean> {
    const state = new Map<string, boolean>()
    for (const s of ALL) for (const r of rulesOf(s.css)) {
      for (const sel of selectorList(r.selector)) {
        const last = sel.split(/[\s>+~]+/u).pop() ?? ''
        const m = popClass.exec(last)
        if (m === null) continue
        const key = m[1] ?? 'popover'
        const anchored = declarations(r.body).some(([p, v]) => p === 'position-anchor' || p === 'position-area' || /\banchor\(/u.test(v))
        state.set(key, (state.get(key) ?? false) || anchored)
      }
    }
    return state
  }

  it('every popover or tooltip class is anchored, or a recorded exemption', () => {
    const bad = [...anchorState()].filter(([key, anchored]) => !anchored && ANCHOR_EXEMPT[key] === undefined).map(([key]) => key)
    assert.deepEqual(bad, [], 'unanchored popover classes without a recorded reason')
  })

  it('the exemption list holds only classes that exist and are still unanchored', () => {
    const state = anchorState()
    for (const key of Object.keys(ANCHOR_EXEMPT)) assert.equal(state.get(key), false, `remove "${key}" from ANCHOR_EXEMPT: it is anchored or gone`)
  })
})

/**
 * The Plugins card's text pairs (defects R2-5): the Save button is the app's neutral primary and the error
 * text is the app's error red mixed with the primary label, so both read at 4.5:1 or better in light and
 * dark. The values below are the theme's (`ui-theme` design-platform.css: neutral-bluish 00, 50, 950, 1000;
 * red 600 in light, red 400 in dark).
 */
describe('Plugins card text contrast (R2-5)', () => {
  type Rgb = readonly [number, number, number]
  const THEME: Readonly<Record<'light' | 'dark', { label: Rgb; foreground: Rgb; error: Rgb; page: Rgb }>> = {
    light: { label: [15, 17, 21], foreground: [255, 255, 255], error: [236, 19, 19], page: [255, 255, 255] },
    dark: { label: [249, 250, 251], foreground: [15, 17, 21], error: [242, 90, 90], page: [21, 21, 23] },
  }
  const channel = (v: number): number => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  const luminance = (c: Rgb): number => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2])
  const contrast = (a: Rgb, b: Rgb): number => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05) }
  const mix = (a: Rgb, b: Rgb, share: number): Rgb => [0, 1, 2].map(i => a[i]! * share + b[i]! * (1 - share)) as unknown as Rgb
  const declOf = (cls: string, prop: string): string => {
    const rule = rulesOf(CLIENT_CSS).find(r => r.selector.trim() === `.cortex-aidlc__${cls}`)
    assert.ok(rule, `the client sheet has .cortex-aidlc__${cls}`)
    const found = declarations(rule.body).find(([p]) => p === prop)
    assert.ok(found, `.cortex-aidlc__${cls} sets ${prop}`)
    return found[1]
  }

  it('Save is the neutral primary: the primary label as fill, its foreground as text', () => {
    assert.match(declOf('btn', 'background'), /^var\(--dsw-alias-label-primary,/u)
    assert.match(declOf('btn', 'color'), /^var\(--dsw-alias-label-primary-foreground,/u)
    for (const mode of ['light', 'dark'] as const) assert.ok(contrast(THEME[mode].foreground, THEME[mode].label) >= 4.5, mode)
  })

  it('the error text is the error red mixed with the primary label, 4.5:1 or better on the page', () => {
    const value = declOf('error', 'color')
    const m = /^color-mix\(in srgb,var\(--dsw-alias-state-error-primary,[^)]*\) (\d+)%,var\(--dsw-alias-label-primary,[^)]*\)\)$/u.exec(value)
    assert.ok(m, `the error colour is a mix of the two tokens: ${value}`)
    const share = Number(m[1]) / 100
    for (const mode of ['light', 'dark'] as const) {
      const t = THEME[mode]
      const ratio = contrast(mix(t.error, t.label, share), t.page)
      assert.ok(ratio >= 4.5, `${mode}: ${ratio.toFixed(2)}:1`)
    }
  })
})

describe('the tab body keeps the pane layers inside it (L93: the float resize corner)', () => {
  it('.cortex-aidlc__body is its own stacking context and still clips', () => {
    const rule = rulesOf(CLIENT_CSS).find(r => r.selector.trim() === '.cortex-aidlc__body')
    assert.ok(rule, 'the client sheet has .cortex-aidlc__body')
    const decls = new Map(declarations(rule.body))
    assert.equal(decls.get('isolation'), 'isolate', 'no pane z-index leaves the tab body')
    assert.equal(decls.get('position'), 'relative')
    assert.equal(decls.get('overflow'), 'hidden')
    assert.equal(decls.has('z-index'), false, 'the body takes no place above host chrome itself')
  })

  it('no pane rule is position:fixed (nothing relies on painting outside the body)', () => {
    for (const sheet of SHEETS) {
      for (const rule of rulesOf(sheet.css)) {
        const fixed = declarations(rule.body).some(([p, v]) => p === 'position' && v.trim() === 'fixed')
        assert.equal(fixed, false, `${sheet.name}: ${rule.selector}`)
      }
    }
  })
})
