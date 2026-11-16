/**
 * Token table and sheet tests (MASTER-PLAN C.1 "a token table test checks every colour comes from a
 * token"; E.4 pane CSS rules): no colour literal outside the token table, every custom property used is a
 * token or a known inline property, the tokens equal the mockup's values, the sheet ports every class of
 * the mockup's style block, hover affordances sit inside `@media (hover: hover)`, `:has()` only on a subject
 * and only for the chat field ring (P6-12), and the
 * reduced-motion rules switch every animation and transition off.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { KEYFRAMES, LOCAL_PROPERTIES, SHEETS, TOKEN_NAMES, TOKENS, mixProperty, paneCss, rawTokenValue, scopeCss, tokenCss, tokenDeclarations, tokenRegistrations, tokenValue } from '../../src/pane/styles/index.js'

const MOCKUP = resolve(process.cwd(), '..', '..', '..', 'cortex-next', 'design', 'final', 'mockup.html')
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '')
/** Values that are colours. `transparent`, `currentColor` and `inherit` are keywords, not colours. */
const COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver)(?![\w-])/u

function mockupCss(): string | null {
  if (!existsSync(MOCKUP)) return null
  const html = readFileSync(MOCKUP, 'utf8')
  const a = html.indexOf('<style>'), b = html.indexOf('</style>')
  return a < 0 || b < 0 ? null : stripComments(html.slice(a + 7, b))
}

/** Walks a sheet and calls `each(selector, atRuleStack)` for every style rule. */
function walkRules(css: string, each: (selector: string, stack: string[]) => void): void {
  const stack: string[] = []
  let buf = ''
  for (const ch of stripComments(css)) {
    if (ch === '{') {
      const pre = buf.trim(); buf = ''
      if (!pre.startsWith('@') && !/^(?:from|to|\d+%)/u.test(pre)) each(pre, stack.slice())
      stack.push(pre)
    } else if (ch === '}') { stack.pop(); buf = '' } else if (ch === ';') buf = ''
    else buf += ch
  }
}

describe('scopeCss', () => {
  it('prefixes classes, ids, custom properties, keyframes and containers', () => {
    const out = scopeCss('.a .b.c:hover > #r-now{animation:pulse 1.6s infinite;width:var(--stw,128px);margin:.5px 14.5px}@keyframes pulse{50%{opacity:.45}}@container pane (max-width:399px){.x{container-name:det}}')
    assert.equal(out, '.aidlc-a .aidlc-b.aidlc-c:hover > [data-aidlc-id="r-now"]{animation:aidlc-pulse 1.6s infinite;width:var(--aidlc-stw,128px);margin:.5px 14.5px}@keyframes aidlc-pulse{50%{opacity:.45}}@container aidlc-pane (max-width:399px){.aidlc-x{container-name:aidlc-det}}')
  })
  it('leaves strings, url() and decimals alone, and drops comments', () => {
    const out = scopeCss('/* .gone */section[data-flip="L:camp"] .camp{fill:url(#g-run);content:".x";transition:opacity .2s}')
    assert.equal(out, 'section[data-flip="L:camp"] .aidlc-camp{fill:url(#g-run);content:".x";transition:opacity .2s}')
  })
  it('keeps element selectors and :where() of the root at the mockup specificity', () => {
    assert.equal(scopeCss(':where(.root) button{padding:0}'), ':where(.aidlc-root) button{padding:0}')
  })
})

describe('token table', () => {
  it('has no colour literal in any component sheet: every colour is a token', () => {
    for (const s of SHEETS) {
      const lines = stripComments(s.css).split('\n')
      lines.forEach((line, i) => { assert.ok(!COLOUR.test(line), `${s.name} line ${String(i + 1)} has a colour literal: ${line.trim()}`) })
    }
  })
  it('uses only tokens and the known inline properties', () => {
    const known = new Set([...TOKEN_NAMES, ...LOCAL_PROPERTIES])
    for (const s of SHEETS) {
      for (const m of stripComments(s.css).matchAll(/var\(--([A-Za-z][\w-]*)/gu)) assert.ok(known.has(m[1]!), `${s.name}: var(--${m[1]!}) is not a token`)
    }
  })
  it('defines every token on the pane root and the tab chip, alias first, then the harness stand-in', () => {
    const css = tokenCss()
    assert.ok(css.startsWith(':where(.aidlc-root,.aidlc-chip){'))
    for (const t of TOKENS) {
      assert.ok(css.includes(`--aidlc-${t.name}:${tokenValue(t)};`), t.name)
      assert.ok(tokenValue(t).includes(`var(--${t.name},`), `${t.name} falls back to the harness stand-in`)
      if (t.alias) assert.ok(rawTokenValue(t).startsWith(`var(${t.alias},`), `${t.name} tries ${t.alias} first`)
      // a text form mixes its raw chain toward the inks; every other token is its raw chain
      if (!t.text) assert.equal(tokenValue(t), rawTokenValue(t), t.name)
    }
  })
  it('the recessed levels are the ink mixed into the surface, not the app layer aliases (white in the app light theme)', () => {
    for (const [name, pct] of [['surface-2', 4], ['surface-3', 8]] as const) {
      const t = TOKENS.find(x => x.name === name)!
      assert.equal(t.alias, null, `${name} has no app alias`)
      assert.equal(t.local, `color-mix(in srgb,var(--aidlc-ink) ${String(pct)}%,var(--aidlc-surface))`, name)
    }
  })
  it('the recessed levels keep a static fallback: mix property, light-dark() pair and a colour registration (L3-av1)', () => {
    const css = tokenCss()
    const decls = tokenDeclarations().map(([p]) => p)
    for (const [name, light, dark, initial] of [['surface-2', '#F5F7FA', '#19202A', '#8080801A'], ['surface-3', '#ECF0F5', '#202834', '#80808029']] as const) {
      const t = TOKENS.find(x => x.name === name)!
      assert.deepEqual(t.fallback, { light, dark, initial }, `${name} fallback pair and registration initial value`)
      assert.equal(mixProperty(t), `--aidlc-${name}-mix`)
      assert.ok(css.includes(`--aidlc-${name}-mix:${t.local};`), `${name}: the mix has its own property`)
      assert.equal(rawTokenValue(t), `var(--${name},var(--aidlc-${name}-mix,light-dark(${light},${dark})))`, `${name}: stand-in, then mix, then the static pair`)
      assert.ok(decls.indexOf(`--aidlc-${name}-mix`) === decls.indexOf(`--aidlc-${name}`) - 1, `${name}: the mix is declared right before the token`)
      assert.ok(css.includes(`@property --aidlc-${name}{syntax:"<color>";inherits:true;initial-value:${initial}}`), `${name}: registered as an inherited colour`)
      // the initial value is used in both app themes, so it is a translucent neutral, never the mockup light value
      assert.ok(!css.includes(`initial-value:${light}`), `${name}: the initial value is not the light-only mockup value`)
    }
    // only these two carry a fallback; the registrations follow the declaration block
    assert.deepEqual(TOKENS.filter(t => t.fallback).map(t => t.name), ['surface-2', 'surface-3'])
    assert.equal(tokenRegistrations(), '@property --aidlc-surface-2{syntax:"<color>";inherits:true;initial-value:#8080801A}@property --aidlc-surface-3{syntax:"<color>";inherits:true;initial-value:#80808029}')
    assert.ok(css.endsWith(tokenRegistrations()) && css.indexOf('}@property') > 0, 'registrations after the block')
    // every token is still declared once and every extra declaration is a mix property of a fallback token
    for (const t of TOKENS) assert.equal(decls.filter(p => p === `--aidlc-${t.name}`).length, 1, t.name)
    for (const p of decls) if (p.endsWith('-mix')) assert.ok(TOKENS.some(t => t.fallback && mixProperty(t) === p), p)
  })
  it('state tints the theme lacks are derived from their base colour (they follow the theme)', () => {
    for (const name of ['run-soft', 'run-line', 'ok-soft', 'wait-soft', 'bad-soft', 'idle-soft', 'idle-mark', 'orbit']) {
      const t = TOKENS.find(x => x.name === name)!
      assert.match(t.local, /^color-mix\(in srgb,var\(--aidlc-[a-z-]+\) \d+%,transparent\)$/u, name)
    }
  })
  it('equals the mockup token values, light and dark', { skip: mockupCss() === null ? 'mockup not on disk' : false }, () => {
    const css = mockupCss()!
    const block = (sel: RegExp): Map<string, string> => {
      const m = sel.exec(css); const out = new Map<string, string>()
      if (!m) return out
      for (const d of m[1]!.matchAll(/--([\w-]+):([^;]+);/gu)) out.set(d[1]!, d[2]!.trim())
      return out
    }
    const light = block(/:root\{([\s\S]*?)\n\}/u)
    const dark = block(/:root\[data-theme="dark"\]\{([\s\S]*?)\n\}/u)
    assert.ok(light.size > 20 && dark.size > 10, 'mockup tokens parsed')
    for (const t of TOKENS) {
      if (light.has(t.name)) assert.equal(t.light, light.get(t.name), `${t.name} light`)
      if (t.dark !== null && dark.has(t.name)) assert.equal(t.dark, dark.get(t.name), `${t.name} dark`)
      if (t.dark !== null && !dark.has(t.name) && light.has(t.name)) assert.fail(`${t.name} has no dark value in the mockup`)
    }
    // every mockup token the pane uses is in the table
    for (const name of light.keys()) if (name !== 'app') assert.ok(TOKEN_NAMES.has(name), `mockup token --${name} is missing`)
  })
})

describe('sheet port', () => {
  const HOST_ONLY = new Set(['demo', 'grp', 'tag', 'frame', 'convo', 'pane', 'pane-body', 'c-head', 'c-body', 'c-col', 'msg-you', 'msg-ai', 'toolrow', 'sys-card', 'c-comp', 'row', 'strip', 'tab', 'reduce'])
  it('ports every class of the mockup style block', { skip: mockupCss() === null ? 'mockup not on disk' : false }, () => {
    const have = paneCss()
    const missing: string[] = []
    for (const m of mockupCss()!.matchAll(/\.([A-Za-z_][\w-]*)/gu)) {
      const c = m[1]!
      if (HOST_ONLY.has(c)) continue
      if (!new RegExp(`\\.aidlc-${c.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w-])`, 'u').test(have)) missing.push(c)
    }
    assert.deepEqual([...new Set(missing)], [])
  })
  it('hover affordances only inside @media (hover: hover) (upstream #6673)', () => {
    for (const s of SHEETS) {
      walkRules(s.css, (sel, stack) => {
        if (!sel.includes(':hover')) return
        assert.ok(stack.some(a => /^@media\s*\(hover:\s*hover\)/u.test(a)), `${s.name}: "${sel}" is not inside @media (hover:hover)`)
      })
    }
  })
  it('uses :has() only on a subject and only where allowed (upstream #8126), and no theme selectors (FINAL-DESIGN 2)', () => {
    const css = paneCss()
    // the one allowed use: the mini chat pill draws the field focus ring (P6-12, requests/A21.md item 30)
    const ALLOWED = ['.aidlc-mchat-in:has(textarea:focus-visible)']
    const uses: string[] = []
    walkRules(css, sel => { for (const one of sel.split(',')) if (one.includes(':has(')) uses.push(one.trim()) })
    assert.deepEqual(uses, ALLOWED, 'every :has() in the pane sheet')
    let rest = css
    for (const a of ALLOWED) rest = rest.split(a).join('')
    assert.ok(!rest.includes(':has('), 'no other :has()')
    assert.ok(!/data-theme|prefers-color-scheme/u.test(SHEETS.map(s => s.css).join('\n')))
  })
  it('defines every keyframe it names, prefixed', () => {
    const css = paneCss()
    for (const k of KEYFRAMES) assert.ok(css.includes(`@keyframes aidlc-${k}`), k)
    for (const m of css.matchAll(/animation:\s*([^;}]+)/gu)) {
      const name = /(?:^|\s)(aidlc-[\w-]+|none)/u.exec(m[1]!)
      assert.ok(name, `animation without a prefixed name: ${m[1]!}`)
    }
  })
  it('switches every animation and transition off under reduced motion (OS setting and host flag)', () => {
    const css = paneCss()
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce){'))
    assert.ok(css.includes('.aidlc-root *,.aidlc-root *::before,.aidlc-root *::after{animation:none !important;transition:none !important}'))
    assert.ok(css.includes('.aidlc-root[data-reduced] *,.aidlc-root[data-reduced] *::before,.aidlc-root[data-reduced] *::after{animation:none !important;transition:none !important}'))
    // and it comes last, so nothing after it turns motion back on
    assert.ok(css.lastIndexOf('animation:none !important') > css.lastIndexOf('@keyframes'))
  })
  it('scopes element rules to the pane root without raising their specificity', () => {
    const css = paneCss()
    assert.ok(css.includes(':where(.aidlc-root) button{'))
    assert.ok(!/(^|\})\s*button\{/u.test(css), 'no bare element rule')
    assert.ok(!/(^|\})\s*\*\{/u.test(css), 'no bare universal rule')
  })
  it("clips the pane root and the docked frame (no scroll container: nothing can shift the pane sideways into the closed layer overhang)", () => {
    const css = paneCss()
    for (const sel of ['.aidlc-root{', '.aidlc-dk{']) {
      const at = css.indexOf(sel)
      assert.ok(at >= 0, `${sel} rule present`)
      const body = css.slice(at, css.indexOf('}', at))
      assert.ok(body.includes('overflow:hidden;overflow:clip'), `${sel} overflow clip after the hidden fallback`)
    }
    // the closed layer still overhangs by 24 px (mockup), which is why the frame must not scroll
    assert.ok(css.includes('.aidlc-layer[hidden]{display:flex;transform:translateX(24px)'))
  })
})

describe('focus and target rules (adversarial round 1)', () => {
  const css = (): string => SHEETS.map(s => stripComments(s.css)).join('\n')
  it('a docked plan pip reached with the keyboard shows its label (P6-8)', () => {
    assert.ok(css().includes('.track:not(.wide) .ph:focus-visible .lb{opacity:1;'), 'the focused pip shows its label')
  })
  it('the small text links are 24 px targets (P6-11)', () => {
    const all = css()
    assert.match(all, /\.nc-refs \.link\{[^}]*padding:3px 0;min-height:24px/u, 'Now card reference links')
    assert.match(all, /\.cl-head \.link\{[^}]*min-height:24px/u, 'Show all / Show fewer')
    assert.match(all, /\.empty \.acts \.link\{[^}]*min-height:24px/u, 'Turn on now')
    // A09-p6: 24 - 2 x 4 = the 16 px heading line, so the layer body does not move when the Reset link shows
    assert.match(all, /\.set-h \.link\{[^}]*min-height:24px;margin:-4px 0;/u, 'settings section links')
    assert.match(all, /\.set-h\{[^}]*line-height:16px/u, 'the settings heading line the link must not grow')
    assert.ok(!/\.set-h \.link\{[^}]*min-height:20px/u.test(all))
    // review round 2: the other text buttons under 24 px
    assert.match(all, /\.set-err \.link\{[^}]*display:inline-flex;align-items:center;min-height:24px;margin:-3\.5px 0/u, 'settings Try again')
    // A09-p6: 24 - 2 x 2 = the 20 px link row of the mockup (.ffacts button{min-height:20px}); -3 px made the card 4 px short
    assert.match(all, /\.ffacts button\{display:inline-flex;align-items:center;min-height:24px;margin:-2px 0\}/u, 'facts links and Stop campaign')
    assert.ok(!/\.ffacts button\{[^}]*min-height:20px/u.test(all), 'no 20 px facts buttons left')
    assert.match(all, /\.healthl \.link\{display:inline-flex;align-items:center;min-height:24px;margin:-1\.5px 0\}/u, 'Health Activity and Stop campaign')
    // review round 3: Activity (21 px line, box 24 from -1.5) and Stop campaign on the next line must not overlap:
    // the second box starts at 21 + 1.5 = 22.5, where the first ends (21 + 1.5)
    assert.ok(all.includes('.healthl .link+.link{margin-top:1.5px}'), 'Stop campaign box starts below the Activity box')
    {
      const line = 21, box = 24, m = -1.5, next = 1.5
      const firstEnd = m + box // first box bottom, from the first line top
      const secondStart = (m + box + m) + next // first flow end, then the second top margin
      assert.ok(secondStart >= firstEnd, `boxes overlap by ${firstEnd - secondStart} px`)
      assert.equal(m + box + m, line, 'the first link keeps its 21 px line')
    }
    assert.match(all, /\.empty \.preset \.link\{display:inline-flex;align-items:center;min-height:24px;margin:-3px 0\}/u, 'setup card Change')
  })
  it("the mini chat field shows focus: the pill draws the 2 px run ring, the field keeps the mockup outline:0 (P6-12)", () => {
    const all = css()
    assert.ok(all.includes('.mchat-in:has(textarea:focus-visible){outline:2px solid var(--run);outline-offset:2px}'), 'the pill ring while the field has focus')
    assert.match(all, /\.mchat-in textarea\{[^}]*outline:0/u, 'the field itself keeps outline:0 (mockup)')
    assert.ok(!/\.mchat-in:focus-within/u.test(all), 'not focus-within: a focused send button keeps its own ring only')
    // the ring is the base focus ring (FINAL-DESIGN 2)
    assert.ok(all.includes(':where(.root) :focus-visible{outline:2px solid var(--run);outline-offset:2px;'), 'same ring as every control')
  })
  it("a no-result plan pip draws the 4.2 unknown mark: dashed 1.5 px ink-3 outline, no state fill, pending connector (requests/A03.md item 24)", () => {
    const all = css()
    const rule = '.ph.unknown .pip{box-shadow:none;outline:1.5px dashed var(--ink-3-mark);outline-offset:-1.5px}'
    assert.ok(all.includes(rule), 'the unknown pip rule')
    // the surface fill stays (the connectors end at the pip centre and must stay hidden under it)
    assert.ok(!/\.ph\.unknown \.pip\{[^}]*background/u.test(all), 'no fill change: the pending surface stays under the outline')
    assert.ok(!/\.ph\.unknown[^{]*::before\{/u.test(all), 'no connector rule: it keeps the pending line')
    // it outranks the pending ring (.ph .pip) and is declared after it
    assert.ok(all.indexOf(rule) > all.indexOf('.ph .pip{'), 'after the base pip rule')
    // the same vocabulary as the rail and the gate mark
    assert.ok(all.includes('.rail i.unknown{background:transparent;outline:1px dashed var(--ink-3-mark)'), 'rail mark')
    assert.ok(all.includes('.gm.unknown{background:transparent;box-shadow:none;outline:1px dashed var(--ink-3-mark)'), 'gate mark')
  })
  it("the hidden map tooltip adds no scroll: it starts at the top left and an empty tip has no box (live L10 / L3-av1)", () => {
    const all = css()
    const base = all.indexOf('.tip{position:absolute;')
    const place = all.indexOf('.tip{left:0;top:0}')
    const empty = all.indexOf('.tip:empty{padding:0;min-width:0;box-shadow:none}')
    assert.ok(base >= 0 && place > base, 'the place rule follows the mockup rule')
    assert.ok(empty > base, 'the empty tip has no padding, width or shadow')
    // the map is the scroll container the tip used to overflow
    assert.ok(all.includes('.map{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto'), 'map scrolls vertically')
  })
  it("dimmed rows and stale blocks fade their marks only, never their text (P6-7)", () => {
    const all = css()
    // lane and inspector agent rows (requests/A08b.md item 14)
    assert.ok(all.includes('.arow.s-done>.anode,.arow.s-failed.linger>.anode{opacity:.5}'), 'agent row disc dims')
    assert.ok(all.includes('.arow.s-done .nm,.arow.s-failed.linger .nm{color:var(--ink-2)}'), 'agent row name in ink-2')
    // map agent and station nodes
    assert.ok(all.includes('.n-ag.s-done>.anode,.n-ag.s-failed.linger>.anode{opacity:.5}'), 'map agent disc dims')
    assert.ok(all.includes('.n-ag.s-done .nm,.n-ag.s-failed.linger .nm{color:var(--ink-2)}'), 'map agent name in ink-2')
    assert.ok(all.includes('.n-st.pending .disc{opacity:.62}'), 'pending station disc dims')
    assert.ok(all.includes('.n-st.pending .lbl .who{color:var(--ink-2)}'), 'pending station title in ink-2')
    // kit down: marks fade, text keeps contrast
    assert.ok(all.includes('.kitdown .kd{filter:saturate(.45)}'), 'kit-derived blocks desaturate')
    // A09-p6: the gate rail pills (span.railw.kd > .rail) and the gate list marks (.gl.kd .gm) are marks too
    assert.ok(all.includes('.kitdown .kd svg,.kitdown .kd .pipw,.kitdown .kd .dot,.kitdown .track.kd .ph::before,.kitdown .kd .rail,.kitdown .gl.kd .gm{opacity:.55}'), 'kit-derived marks fade')
    assert.ok(all.includes('.kitdown .gl.kd .gm.skip{opacity:.33}'), 'a skipped gate mark keeps its own 60 % under the fade (.6 x .55)')
    // review round 3: pips and connectors fade separately, so in kit down no connector runs under a pip
    // (circle 6.5, diamond 7, off dash 4.5 px half widths; right end = own pip, left end = the previous pip)
    for (const rule of [
      '.kitdown .track.kd .ph::before{left:calc(-50% + 6.5px);right:calc(50% + 6.5px)}',
      '.kitdown .track.kd .ph.off::before{right:calc(50% + 4.5px)}',
      '.kitdown .track.kd .ph.human::before,.kitdown .track.kd .ph.waiting::before{right:calc(50% + 7px)}',
      '.kitdown .track.kd .ph.off+.ph::before{left:calc(-50% + 4.5px)}',
      '.kitdown .track.kd .ph.human+.ph::before,.kitdown .track.kd .ph.waiting+.ph::before{left:calc(-50% + 7px)}',
    ]) assert.ok(all.includes(rule), `kit-down connector inset: ${rule}`)
    {
      // a diamond is an 11 px square turned 45 deg with 2 px corners: its tip reaches 11 / sqrt 2 - 2 (sqrt 2 - 1) px
      const tip = 11 / Math.SQRT2 - 2 * (Math.SQRT2 - 1)
      assert.ok(Math.abs(tip - 7) < 0.1, `diamond inset 7 px matches the tip (${tip.toFixed(2)} px)`)
    }
    // the diamond inset is declared after the off inset (equal specificity): a human gate that is off draws a diamond
    assert.ok(all.indexOf('.kitdown .track.kd .ph.human::before') > all.indexOf('.kitdown .track.kd .ph.off::before'))
    assert.ok(all.indexOf('.kitdown .track.kd .ph.human+.ph::before') > all.indexOf('.kitdown .track.kd .ph.off+.ph::before'))
    // no whole-row, whole-node or whole-block opacity on these any more
    for (const bad of [
      /\.arow\.s-done,\.arow\.s-failed\.linger\{[^}]*opacity/u,
      /\.n-ag\.s-done,\.n-ag\.s-failed\.linger\{[^}]*opacity/u,
      /\.n-st\.pending\{[^}]*opacity/u,
      /\.kitdown \.kd\{[^}]*opacity/u,
    ]) assert.ok(!bad.test(all), `no ${bad.source}`)
  })
})

describe('settings sheet cover (live scenario L1-av1)', () => {
  const sheet = (): string => stripComments(SHEETS.find(s => s.name === 'settings')!.css)
  const rule = (css: string, sel: string): string => {
    const at = css.indexOf(`${sel}{`)
    assert.ok(at >= 0, `${sel} rule present`)
    return css.slice(at + sel.length + 1, css.indexOf('}', at))
  }
  it('the sheet is never see-through: opaque surface, opacity 1 open and closed, only its contents fade', () => {
    const css = sheet()
    const open = rule(css, '.layer.settings')
    assert.match(open, /(^|;)opacity:1(;|$)/u, 'open sheet opacity 1')
    assert.match(open, /(^|;)background:var\(--surface\)(;|$)/u, 'the sheet paints the pane surface')
    assert.ok(!/opacity/u.test(/transition:([^;]*)/u.exec(open)?.[1] ?? ''), 'the sheet itself never fades')
    assert.match(rule(css, '.layer.settings[hidden]'), /(^|;)opacity:1(;|$)/u, 'the closed sheet does not start from 0: no half-faded frame')
    assert.match(rule(css, '.layer.settings>*'), /transition:opacity \.28s/u, 'its contents fade in 280 ms')
    assert.match(rule(css, '.layer.settings[hidden]>*'), /opacity:0/u, 'contents start hidden')
    // the shared drill-in layer keeps the mockup fade; the settings rules outrank it (two classes, three with [hidden])
    const shell = stripComments(SHEETS.find(s => s.name === 'shell')!.css)
    assert.ok(shell.includes('.layer[hidden]{display:flex;transform:translateX(24px);opacity:0;'))
  })
  it('the pane beside the 480 px sheet is dimmed by the theme mask and the root clips it', () => {
    const css = sheet()
    assert.ok(rule(css, '.layer.settings').includes('box-shadow:0 0 0 100vmax var(--scrim)'), 'docked: the dim spread (clipped by the root)')
    assert.ok(rule(css, '.layer.settings[hidden]').includes('box-shadow:0 0 0 100vmax transparent'), 'closed: no dim')
    const wide = css.slice(css.indexOf('@container pane (min-width:640px){'))
    assert.ok(wide.includes('.layer.settings{left:auto;width:480px;box-shadow:var(--shadow),0 0 0 100vmax var(--scrim)}'), 'sheet: elevation and the dim')
    assert.ok(wide.includes('.layer.settings[hidden]{box-shadow:var(--shadow),0 0 0 100vmax transparent}'), 'closed sheet: same shadow list, no dim (interpolates)')
    const scrim = TOKENS.find(t => t.name === 'scrim')!
    assert.equal(scrim.alias, '--dsw-alias-bg-mask-1')
    // the spread shadow paints above everything under z-index 25 except the toast; the root clips it to the pane
    assert.ok(paneCss().includes('.aidlc-root{position:absolute;inset:0;overflow:hidden;overflow:clip'), 'root clips')
    assert.ok(paneCss().includes('.aidlc-layer.aidlc-settings{z-index:25;'), 'scoped')
  })
})

describe('parked reasons wrap (live scenario L5-aw1)', () => {
  // jsdom has no layout, so the rule is checked as text: the declarations that let a line with no break
  // opportunity wrap inside the unit row instead of widening the campaign column.
  const decls = (css: string, sel: string): string[] => {
    const out: string[] = []
    for (let at = css.indexOf(`${sel}{`); at >= 0; at = css.indexOf(`${sel}{`, at + 1)) {
      const before = css[at - 1]
      if (before !== undefined && !/[\s},{]/u.test(before)) continue
      out.push(...css.slice(at + sel.length + 1, css.indexOf('}', at)).split(';').map(d => d.trim()).filter(Boolean))
    }
    return out
  }
  it('a 70-character unbroken token in a parked reason breaks inside the row: never cut, no sideways scroll', () => {
    const token = 'typeOneOfPropertiesRequiredAdditionalPropertiesPatternPropertiesItems0'
    assert.equal(token.length, 70)
    assert.ok(!/[^A-Za-z0-9]/u.test(token), 'the token has no break opportunity of its own: only overflow-wrap can break it')
    const css = stripComments(SHEETS.find(s => s.name === 'campaign')!.css)
    const base = decls(css, '.urow .s')
    assert.ok(base.includes('white-space:nowrap') && base.includes('text-overflow:ellipsis'), 'plain status lines stay one line')
    assert.ok(base.includes('grid-column:1 / 3'), 'the line spans the whole row')
    const wrap = decls(css, '.urow .s.wrap')
    assert.ok(wrap.length > 0, '.urow .s.wrap rule present')
    assert.ok(wrap.includes('white-space:normal'), 'wraps')
    assert.ok(wrap.includes('overflow-wrap:anywhere'), 'an unbroken token breaks anywhere (and stops counting toward the min-content width)')
    assert.ok(wrap.includes('min-width:0'), 'the grid item may shrink under its longest word')
    assert.ok(wrap.includes('overflow:visible') && wrap.includes('text-overflow:clip'), 'never cut, no ellipsis')
    assert.ok(css.indexOf('.urow .s.wrap{') > css.indexOf('.urow .s{'), 'declared after the one-line rule')
    // the unit name beside it follows the same (r3) rule
    const name = decls(css, '.urow .u')
    assert.ok(name.includes('overflow-wrap:anywhere') && name.includes('min-width:0'))
    // the row gives the text a track that can shrink to nothing
    assert.ok(decls(css, '.urow').includes('grid-template-columns:minmax(0,1fr) auto'))
    // nothing later in the scoped pane sheet takes the wrap back
    const scoped = paneCss()
    const sel = '.aidlc-urow .aidlc-s.aidlc-wrap'
    assert.ok(scoped.includes(`${sel}{`), 'scoped rule present')
    const all = decls(scoped, sel)
    assert.deepEqual(all.filter(d => d.startsWith('overflow-wrap:')), ['overflow-wrap:anywhere'])
    assert.deepEqual(all.filter(d => d.startsWith('white-space:')), ['white-space:normal'])
  })
  it('the same reason in the unit view finding (.gf) breaks an unbroken token inside the inspector', () => {
    // Details.tsx draws a parked reason as a block .gf: the box clips (three-line clamp), so the token must break
    const css = stripComments(SHEETS.find(s => s.name === 'lanes')!.css)
    const gf = decls(css, '.gf')
    assert.ok(gf.length > 0, '.gf rule present')
    assert.ok(gf.includes('overflow-wrap:anywhere'), 'an unbroken token breaks anywhere instead of being clipped at the right edge')
    assert.ok(gf.includes('overflow:hidden') && gf.includes('-webkit-line-clamp:3'), 'the three-line clamp is kept')
    assert.ok(!gf.some(d => d.startsWith('white-space:') || d.startsWith('text-overflow:')), 'no one-line rule, no ellipsis')
    // nothing later in the scoped pane sheet takes the wrap back
    const all = decls(paneCss(), '.aidlc-gf')
    assert.ok(all.length > 0, 'scoped rule present')
    assert.deepEqual(all.filter(d => d.startsWith('overflow-wrap:')), ['overflow-wrap:anywhere'])
    assert.ok(!all.some(d => d === 'white-space:nowrap' || d === 'overflow-wrap:normal' || d === 'word-break:keep-all'))
  })
})
