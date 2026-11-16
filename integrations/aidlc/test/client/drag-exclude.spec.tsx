/**
 * Scroll viewports carry `data-window-drag-exclude` (MASTER-PLAN E.4 "Pane CSS rules", upstream #7642): every
 * element of the rendered pane that a sheet rule makes scrollable (`overflow: auto | scroll`) has the mark,
 * in the docked and full-screen layouts, general and campaign, and in the whole-pane states. Form fields
 * (the mini chat's textarea) are not viewports. Viewports still unmarked by their owner are listed in
 * KNOWN_GAPS with the request that asks for the mark; the test fails on any other unmarked viewport, and
 * when a listed one is fixed (so the list shrinks).
 */

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { createDevActions, DevSource, parseParams } from '../../src/pane/dev/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { scopeCss, SHEETS } from '../../src/pane/styles/index.js'
import { cssRules, declarations, selectorList } from './css.js'
import { FakeTimers } from './helpers.js'

/** Unmarked viewports reported to their owner (build/requests/A20.md). Keys are scoped selectors. */
// none left: A08a marked the full-screen main column (FullShell) and the whole-pane states (StateScreen)
const KNOWN_GAPS: Readonly<Record<string, string>> = {}

const SCROLL = /^(auto|scroll|overlay)$/u

/** Scoped selectors of every rule that makes an element scrollable. */
function viewportSelectors(): string[] {
  const out = new Set<string>()
  for (const s of SHEETS) {
    for (const r of cssRules(scopeCss(s.css))) {
      const scrolls = declarations(r.body).some(([p, v]) => (p === 'overflow' || p === 'overflow-x' || p === 'overflow-y') && v.split(/\s+/u).some(x => SCROLL.test(x.replace('!important', '').trim())))
      if (!scrolls) continue
      for (const sel of selectorList(r.selector)) if (!/::|textarea|input|select/u.test(sel)) out.add(sel)
    }
  }
  return [...out]
}

const CASES: { name: string; query: string; ui?: { paneWidth: number } }[] = [
  { name: 'general docked', query: 'scn=general&at=24' },
  { name: 'general full', query: 'scn=general&at=24&mode=full', ui: { paneWidth: 1440 } },
  { name: 'general full narrow', query: 'scn=general&at=24&mode=full', ui: { paneWidth: 400 } },
  { name: 'general full timeline', query: 'scn=general&at=24&mode=full&view=timeline', ui: { paneWidth: 1440 } },
  { name: 'general full mid', query: 'scn=general&at=24&mode=full', ui: { paneWidth: 1000 } },
  { name: 'translation docked', query: 'scn=translation&at=30' },
  { name: 'translation full', query: 'scn=translation&at=30&mode=full', ui: { paneWidth: 1440 } },
  { name: 'off', query: 'scn=off' },
  { name: 'not set up', query: 'scn=notinit' },
  { name: 'kit problem', query: 'scn=kit' },
]

function markup(query: string, ui?: { paneWidth: number }): string {
  const source = new DevSource({ params: parseParams(query, 1600), timers: new FakeTimers() })
  try {
    return renderToStaticMarkup(<Pane source={source} actions={createDevActions(source)} initialUi={ui ?? {}} dev={{ chat: { get: () => source.getChat(), subscribe: fn => source.subscribeChat(fn), send: t => source.sendChat(t) }, clock: () => source.clock(), ui: { view: source.params.view, open: null, sel: null }, approveRoute: true }} />)
  } finally { source.dispose() }
}

describe('scroll viewports are marked data-window-drag-exclude (#7642)', () => {
  const req = createRequire(import.meta.url)
  const { JSDOM } = req('jsdom') as { JSDOM: new (html: string) => { window: { document: Document; close(): void } } }
  const selectors = viewportSelectors()

  it('finds the viewports in the sheets', () => {
    for (const s of ['.aidlc-dk-scroll', '.aidlc-layer-b', '.aidlc-fs-left', '.aidlc-insp']) assert.ok(selectors.includes(s), s)
  })

  it('every rendered viewport carries the mark, but the known gaps', () => {
    const unmarked = new Map<string, string[]>()
    const seen = new Set<string>()
    for (const c of CASES) {
      const dom = new JSDOM(`<!doctype html><body>${markup(c.query, c.ui)}</body>`)
      const doc = dom.window.document
      for (const sel of selectors) {
        let els: Element[]
        try { els = Array.from(doc.querySelectorAll(sel)) } catch { continue }
        for (const el of els) {
          seen.add(sel)
          if (el.hasAttribute('data-window-drag-exclude')) continue
          unmarked.set(sel, [...(unmarked.get(sel) ?? []), c.name])
        }
      }
      dom.window.close()
    }
    assert.ok(seen.size >= 4, `viewports rendered: ${[...seen].join(', ')}`)
    const unexpected = [...unmarked].filter(([sel]) => KNOWN_GAPS[sel] === undefined).map(([sel, where]) => `${sel} (${[...new Set(where)].join(', ')})`)
    assert.deepEqual(unexpected, [], 'scroll viewports without data-window-drag-exclude')
    const fixed = Object.keys(KNOWN_GAPS).filter(sel => seen.has(sel) && !unmarked.has(sel))
    assert.deepEqual(fixed, [], 'these known gaps are fixed now: remove them from KNOWN_GAPS')
  })
})
