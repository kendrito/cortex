/**
 * Token contrast against the real themes (adversarial round 1: P6-1, P6-16 and the light surfaces).
 * Resolves the pane tokens the way a browser does, with a small evaluator for `var()`, `color-mix(in srgb)`,
 * `rgb()`, `rgba()`, hex and `transparent`, in four themes: the app's light and dark (the `body` and
 * `body[data-ds-dark-theme]` blocks of `packages/client/ui-theme/src/styles/design-platform.css`) and the
 * harness's light and dark (the mockup's `:root` blocks, which the harness defines as stand-ins).
 *
 * - The recessed levels (`surface-2`, `surface-3`) differ from the surface and from each other in every
 *   theme (the app's light `bg-layer-1/2` equal `bg-base`, which made every recessed group and hover white).
 * - Every text token meets 4.5:1 on the surface, both recessed levels and each soft card (FINAL-DESIGN 13).
 * - The labels on the run and failed timeline bars meet 4.5:1.
 * - No state fill token is used as a text colour in the sheet, nor in an inline style of a pane component (R2-1).
 */

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { SHEETS, TOKENS, mixProperty, tokenDeclarations, tokenValue } from '../../src/pane/styles/index.js'

const THEME_FILE = resolve(process.cwd(), '..', '..', 'packages', 'client', 'ui-theme', 'src', 'styles', 'design-platform.css')
const MOCKUP = resolve(process.cwd(), '..', '..', '..', 'cortex-next', 'design', 'final', 'mockup.html')
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//gu, '')

/** The pane sources outside the sheets (the sheets are scanned as CSS): every .ts and .tsx under src/pane. */
const PANE_SRC = resolve(process.cwd(), 'src', 'pane')
function paneSources(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (p !== join(PANE_SRC, 'styles')) walk(p) } else if (/\.tsx?$/u.test(e.name)) out.push(p)
    }
  }
  if (existsSync(PANE_SRC)) walk(PANE_SRC)
  return out.sort()
}

/**
 * Inline text colours that name a state fill (R2-1): a `color` key or property (never `stopColor`,
 * `backgroundColor`, `borderColor` or `background-color`) whose value is `var(--aidlc-run|ok|bad|wait-fill|idle)`.
 */
function inlineFillText(src: string): { index: number; text: string }[] {
  const re = /(?<![\w-])["']?color["']?\s*:\s*["'`]?\s*var\(--aidlc-(?:run|ok|bad|wait-fill|idle)\)/gu
  return [...src.matchAll(re)].map(m => ({ index: m.index ?? 0, text: m[0] }))
}

/* ---------------------------------------------------------------- reading the themes */

/** Custom property declarations of every top-level block whose selector is exactly `selector`. */
function declsOf(css: string, selector: string): Map<string, string> {
  const out = new Map<string, string>()
  const src = strip(css)
  let i = 0
  while (i < src.length) {
    const open = src.indexOf('{', i)
    if (open < 0) break
    const sel = src.slice(i, open).trim()
    let depth = 1, j = open + 1
    while (j < src.length && depth > 0) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++ }
    if (sel === selector) for (const d of src.slice(open + 1, j - 1).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu)) out.set(d[1]!, d[2]!.trim())
    i = j
  }
  return out
}

type Vars = Map<string, string>

function appThemes(): { light: Vars; dark: Vars } | null {
  if (!existsSync(THEME_FILE)) return null
  const css = readFileSync(THEME_FILE, 'utf8')
  const light = declsOf(css, 'body')
  const dark = new Map([...light, ...declsOf(css, 'body[data-ds-dark-theme]')])
  return { light, dark }
}

function harnessThemes(): { light: Vars; dark: Vars } | null {
  if (!existsSync(MOCKUP)) return null
  const html = readFileSync(MOCKUP, 'utf8')
  const a = html.indexOf('<style>'), b = html.indexOf('</style>')
  if (a < 0 || b < 0) return null
  const css = strip(html.slice(a + 7, b))
  const block = (re: RegExp): Vars => {
    const m = re.exec(css); const out: Vars = new Map()
    if (m) for (const d of m[1]!.matchAll(/(--[\w-]+):([^;]+);/gu)) out.set(d[1]!, d[2]!.trim())
    return out
  }
  const light = block(/:root\{([\s\S]*?)\n\}/u)
  const dark = new Map([...light, ...block(/:root\[data-theme="dark"\]\{([\s\S]*?)\n\}/u)])
  return { light, dark }
}

/** A theme's variables plus the pane's token declarations, mix properties included (what `.aidlc-root` sees). */
function withTokens(theme: Vars): Vars {
  const v = new Map(theme)
  for (const [p, val] of tokenDeclarations()) v.set(p, val)
  return v
}

/** The key (not a custom property) the evaluator reads for the used colour scheme of `light-dark()`. */
const SCHEME = 'color-scheme'

/* ---------------------------------------------------------------- the evaluator */

/** sRGB 0-255 channels and alpha 0-1. */
type Rgba = [number, number, number, number]

/** Splits on top-level commas. */
function args(s: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const ch of s) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch
  }
  if (cur.trim() !== '') out.push(cur.trim())
  return out
}

/** The text inside the parentheses of a function call that spans the whole string. */
function inner(s: string, name: string): string | null {
  if (!s.startsWith(`${name}(`) || !s.endsWith(')')) return null
  return s.slice(name.length + 1, -1)
}

function colour(expr: string, vars: Vars, depth = 0): Rgba {
  assert.ok(depth < 64, `runaway reference in ${expr}`)
  const s = expr.trim()
  const v = inner(s, 'var')
  if (v !== null) {
    const [name, ...rest] = args(v)
    const have = vars.get(name!)
    if (have !== undefined) return colour(have, vars, depth + 1)
    assert.ok(rest.length > 0, `undefined ${name!} without a fallback`)
    return colour(rest.join(','), vars, depth + 1)
  }
  const cm = inner(s, 'color-mix')
  if (cm !== null) {
    const [space, a, b] = args(cm)
    assert.equal(space, 'in srgb')
    const stop = (x: string): { c: Rgba; p: number | null } => {
      const m = /\s(\d+(?:\.\d+)?)%\s*$/u.exec(x)
      return m ? { c: colour(x.slice(0, m.index), vars, depth + 1), p: Number(m[1]) / 100 } : { c: colour(x, vars, depth + 1), p: null }
    }
    const A = stop(a!), B = stop(b!)
    let p1 = A.p ?? (B.p === null ? 0.5 : 1 - B.p)
    let p2 = B.p ?? 1 - p1
    const sum = p1 + p2
    const scale = sum < 1 ? sum : 1
    p1 /= sum; p2 /= sum
    const alpha = A.c[3] * p1 + B.c[3] * p2
    if (alpha === 0) return [0, 0, 0, 0]
    const ch = (i: number): number => (A.c[i]! * A.c[3] * p1 + B.c[i]! * B.c[3] * p2) / alpha
    return [ch(0), ch(1), ch(2), alpha * scale]
  }
  const ld = inner(s, 'light-dark')
  if (ld !== null) {
    const [l, d] = args(ld)
    return colour(vars.get(SCHEME) === 'dark' ? d! : l!, vars, depth + 1)
  }
  if (s === 'transparent') return [0, 0, 0, 0]
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(s)
  if (hex) {
    let h = hex[1]!
    if (h.length === 3) h = h.split('').map(c => c + c).join('')
    const n = (i: number): number => parseInt(h.slice(i, i + 2), 16)
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1]
  }
  const rgb = inner(s, 'rgb') ?? inner(s, 'rgba')
  if (rgb !== null) {
    const parts = rgb.split(/[\s,/]+/u).filter(Boolean)
    const a = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3])
    return [Number(parts[0]), Number(parts[1]), Number(parts[2]), a]
  }
  return assert.fail(`not a colour this evaluator reads: ${s}`)
}

const over = (c: Rgba, bg: Rgba): Rgba => [0, 1, 2].map(i => c[i]! * c[3] + bg[i]! * (1 - c[3])).concat(1) as Rgba
const lin = (c: number): number => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
const lum = (c: Rgba): number => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
function contrast(a: Rgba, b: Rgba): number { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const show = (c: Rgba): string => `rgb(${c.slice(0, 3).map(n => Math.round(n)).join(',')})`

/* ---------------------------------------------------------------- the four themes */

const app = appThemes()
const harness = harnessThemes()
const themes: { name: string; vars: Vars }[] = [
  ...(app ? [{ name: 'app light', vars: withTokens(app.light) }, { name: 'app dark', vars: withTokens(app.dark) }] : []),
  ...(harness ? [{ name: 'harness light', vars: withTokens(harness.light) }, { name: 'harness dark', vars: withTokens(harness.dark) }] : []),
]
const tok = (vars: Vars, name: string): Rgba => colour(`var(--aidlc-${name})`, vars)
/** The surfaces text sits on: the pane, both recessed levels and every soft card (drawn over the pane). */
function surfaces(vars: Vars): { name: string; c: Rgba }[] {
  const base = tok(vars, 'surface')
  return ['surface', 'surface-2', 'surface-3', 'run-soft', 'ok-soft', 'wait-soft', 'bad-soft'].map(n => ({ name: n, c: over(tok(vars, n), base) }))
}

const TEXT = ['ink', 'ink-2', 'ink-3', 'run-text', 'ok-text', 'wait', 'bad-text']

describe('token contrast in the real themes', { skip: app === null ? 'design-platform.css not in the checkout' : false }, () => {
  it('reads both app themes and both harness themes', () => {
    assert.ok(app !== null && app.light.size > 50 && app.dark.size > 50, 'app theme variables parsed')
    assert.ok(app.light.has('--dsw-alias-bg-base') && app.dark.get('--dsw-alias-bg-base') !== app.light.get('--dsw-alias-bg-base'))
    if (harness) assert.ok(harness.light.has('--surface') && harness.dark.has('--surface'))
  })

  it('recessed levels differ from the surface and from each other in every theme (no white Now card in light)', () => {
    for (const { name, vars } of themes) {
      const s = tok(vars, 'surface'), s2 = over(tok(vars, 'surface-2'), s), s3 = over(tok(vars, 'surface-3'), s)
      const dist = (a: Rgba, b: Rgba): number => Math.max(...[0, 1, 2].map(i => Math.abs(a[i]! - b[i]!)))
      assert.ok(dist(s, s2) >= 6, `${name}: surface-2 ${show(s2)} is the surface ${show(s)}`)
      assert.ok(dist(s2, s3) >= 6, `${name}: surface-3 ${show(s3)} is surface-2 ${show(s2)}`)
      assert.ok(dist(s, s3) >= 12, `${name}: surface-3 ${show(s3)} is too close to the surface ${show(s)}`)
    }
  })

  it('no token resolves to an app alias that equals bg-base in the light theme, except the surface itself', () => {
    const light = themes.find(t => t.name === 'app light')!.vars
    const base = colour('var(--dsw-alias-bg-base)', light)
    for (const name of ['surface-2', 'surface-3', 'idle-soft', 'run-soft', 'ok-soft', 'wait-soft', 'bad-soft']) {
      const c = over(tok(light, name), base)
      assert.notDeepEqual(c.slice(0, 3).map(Math.round), base.slice(0, 3).map(Math.round), `${name} renders as the surface in the app light theme`)
    }
  })

  it('every text token meets 4.5:1 on the surface, the recessed levels and every soft card (FINAL-DESIGN 13)', () => {
    const fails: string[] = []
    for (const { name, vars } of themes) {
      for (const t of TEXT) {
        const c = tok(vars, t)
        for (const bg of surfaces(vars)) {
          const r = contrast(over(c, bg.c), bg.c)
          if (r < 4.5) fails.push(`${name}: ${t} ${show(c)} on ${bg.name} ${show(bg.c)} is ${r.toFixed(2)}:1`)
        }
      }
    }
    assert.deepEqual(fails, [])
  })

  it('the app theme state aliases are fills, so the text forms differ from them in the app light theme', () => {
    const light = themes.find(t => t.name === 'app light')!.vars
    for (const [text, alias] of [['ok-text', '--dsw-alias-state-success-primary'], ['wait', '--dsw-alias-state-warn-label'], ['run-text', '--dsw-alias-state-business-primary'], ['bad-text', '--dsw-alias-state-error-primary']] as const) {
      const white = colour('var(--dsw-alias-bg-base)', light)
      assert.ok(contrast(colour(`var(${alias})`, light), white) < 4.6, `${alias} is a fill colour (the test premise)`)
      assert.ok(contrast(tok(light, text), white) >= 4.5, `${text} reads on white`)
    }
  })

  it('the labels on the running and failed timeline bars meet 4.5:1 in every theme (P6-16)', () => {
    for (const { name, vars } of themes) {
      const label = tok(vars, 'on-strong')
      for (const fill of ['run-text', 'bad-text']) {
        const r = contrast(label, tok(vars, fill))
        assert.ok(r >= 4.5, `${name}: on-strong ${show(label)} on ${fill} ${show(tok(vars, fill))} is ${r.toFixed(2)}:1`)
      }
    }
    const tl = SHEETS.find(s => s.name === 'timeline')!.css
    assert.ok(tl.includes('.tl-seg.cur{background:var(--run-text)}') && tl.includes('.tl-seg.failed{background:var(--bad-text)}'), 'the labelled bars use the text-strength fills')
  })

  it("the settings sheet's surface is opaque and the scrim beside it dims in every theme (L1-av1)", () => {
    for (const { name, vars } of themes) {
      const s = tok(vars, 'surface')
      assert.equal(s[3], 1, `${name}: the pane surface ${show(s)} is not opaque`)
      const scrim = tok(vars, 'scrim')
      assert.ok(scrim[3] >= 0.2 && scrim[3] <= 0.6, `${name}: scrim alpha ${String(scrim[3])} out of range`)
      // the dimmed pane beside the sheet differs from the sheet, so the sheet edge reads
      const dimmed = over(scrim, s)
      const d = Math.max(...[0, 1, 2].map(i => Math.abs(dimmed[i]! - s[i]!)))
      assert.ok(d >= 5, `${name}: the dimmed pane ${show(dimmed)} looks like the sheet ${show(s)}`)
    }
    const appDark = themes.find(t => t.name === 'app dark')
    if (appDark) assert.ok(tok(appDark.vars, 'scrim')[3] >= 0.45, 'app dark: the scrim is the theme mask (.5)')
  })

  it('tertiary text (ink-3) is a text form at 4.5:1 everywhere; the unmixed value stays as the mark token (P6-6, H5-7)', () => {
    const text = TOKENS.find(x => x.name === 'ink-3')
    const mark = TOKENS.find(x => x.name === 'ink-3-mark')
    assert.ok(text?.text && text.text.all < 100, 'ink-3 mixes toward the pane ink')
    assert.ok(mark && mark.text === undefined, 'ink-3-mark is not mixed')
    assert.equal(mark.alias, text.alias, 'the mark keeps the tertiary alias')
    for (const { name, vars } of themes) {
      const c = tok(vars, 'ink-3')
      for (const bg of surfaces(vars)) {
        const r = contrast(over(c, bg.c), bg.c)
        assert.ok(r >= 4.5, `${name}: ink-3 ${show(c)} on ${bg.name} ${show(bg.c)} is ${r.toFixed(2)}:1`)
      }
      // the mark is the theme's own tertiary value (a dashed outline, never text)
      assert.deepEqual(tok(vars, 'ink-3-mark'), colour(name.startsWith('app') ? 'var(--dsw-alias-label-tertiary)' : 'var(--ink-3)', vars), `${name}: ink-3-mark`)
    }
    // no sheet draws text in the mark token
    for (const sh of SHEETS) assert.ok(!/(^|[{;\s])color:var\(--ink-3-mark\)/u.test(strip(sh.css)), `${sh.name}: ink-3-mark used as a text colour`)
  })
})

describe('recessed level static fallback (live scenario L3-av1)', () => {
  const hex = (c: Rgba): string => `#${c.slice(0, 3).map(n => Math.round(n).toString(16).padStart(2, '0')).join('').toUpperCase()}`
  for (const name of ['surface-2', 'surface-3']) {
    it(`${name} resolves to the mockup pair when its mix is unusable, in the used colour scheme`, () => {
      const t = TOKENS.find(x => x.name === name)!
      assert.ok(t.fallback, `${name} has a static fallback`)
      assert.equal(t.fallback.light, t.light, `${name} light fallback is the mockup value`)
      assert.equal(t.fallback.dark, t.dark, `${name} dark fallback is the mockup value`)
      // a working mix is used as before (no stand-in, no app alias: the pane ink into the pane surface)
      const ok = withTokens(new Map())
      assert.notEqual(hex(tok(ok, name)), t.fallback.light, `${name} uses its mix when the mix is usable`)
      // an undefined or cyclic ink or surface makes the mix property the guaranteed-invalid value
      for (const scheme of ['light', 'dark'] as const) {
        const broken = withTokens(new Map<string, string>([[SCHEME, scheme]]))
        broken.delete(mixProperty(t))
        const c = tok(broken, name)
        assert.equal(c[3], 1, `${name} (${scheme}) is opaque`)
        assert.equal(hex(c), scheme === 'dark' ? t.fallback.dark : t.fallback.light, `${name} (${scheme})`)
      }
    })
  }
  it('the registration initial value reads as a recessed level with readable app text in both app themes', { skip: app === null ? 'design-platform.css not in the checkout' : false }, () => {
    // a defined but non-colour ink or surface: the token is invalid at computed-value time, so it takes the
    // registered initial value, and the text colour inherits the app label colour
    const dist = (a: Rgba, b: Rgba): number => Math.max(...[0, 1, 2].map(i => Math.abs(a[i]! - b[i]!)))
    for (const [name, vars] of [['app light', app!.light], ['app dark', app!.dark]] as const) {
      const base = colour('var(--dsw-alias-bg-base)', vars)
      const label = colour('var(--dsw-alias-label-primary)', vars)
      const drawn: Rgba[] = []
      for (const t of TOKENS.filter(x => x.fallback)) {
        const init = colour(t.fallback!.initial, vars)
        assert.ok(init[3] > 0 && init[3] < 1, `${t.name}: the initial value ${t.fallback!.initial} is translucent`)
        const c = over(init, base)
        drawn.push(c)
        assert.ok(dist(c, base) >= 6, `${name}: ${t.name} initial value ${show(c)} looks like bg-base ${show(base)}`)
        const r = contrast(label, c)
        assert.ok(r >= 4.5, `${name}: label-primary ${show(label)} on ${t.name} initial value ${show(c)} is ${r.toFixed(2)}:1`)
      }
      assert.equal(drawn.length, 2)
      assert.ok(dist(drawn[0]!, drawn[1]!) >= 5, `${name}: the two recessed initial values ${show(drawn[0]!)} and ${show(drawn[1]!)} differ`)
    }
  })
  it('the harness stand-in still wins over the mix and the fallback', () => {
    const v = withTokens(new Map([['--surface-2', '#010203']]))
    assert.equal(hex(tok(v, 'surface-2')), '#010203')
  })
})

describe('text uses the text forms', () => {
  it('no state fill token is a text colour in any sheet', () => {
    for (const s of SHEETS) {
      for (const m of strip(s.css).matchAll(/(^|[{;\s])color:var\(--(run|ok|bad|wait-fill|idle)\)/gu)) assert.fail(`${s.name}: color:var(--${m[2]!}) is a fill used as text; use the text form`)
    }
  })
  it('the inline style scan finds a fill used as text and ignores fills that are not text (adversarial round 2, R2-1)', () => {
    for (const hit of [
      "const BAD = { color: 'var(--aidlc-bad)' }",
      'style={{ color: "var(--aidlc-run)" }}',
      'style={{ "color": `var(--aidlc-ok)` }}',
      '<span style="color:var(--aidlc-wait-fill)">',
      "{ color:'var(--aidlc-idle)' }",
    ]) assert.equal(inlineFillText(hit).length, 1, hit)
    for (const miss of [
      "{ color: 'var(--aidlc-bad-text)' }",
      "{ color: 'var(--aidlc-run-text)' }",
      "{ color: 'var(--aidlc-wait)' }",
      '<stop stopColor="var(--aidlc-run)" />',
      "{ backgroundColor: 'var(--aidlc-bad)' }",
      "{ borderColor: 'var(--aidlc-ok)' }",
      "{ 'background-color': 'var(--aidlc-run)' }",
      "{ fill: 'var(--aidlc-bad)' }",
    ]) assert.deepEqual(inlineFillText(miss), [], miss)
  })
  it('no state fill token is a text colour in an inline style of any pane component (adversarial round 2, R2-1)', () => {
    const files = paneSources()
    assert.ok(files.length > 20, `pane sources found (${String(files.length)})`)
    const bad: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const m of inlineFillText(src)) bad.push(`${relative(PANE_SRC, f)}:${String(src.slice(0, m.index).split(/\r?\n/u).length)} ${m.text}`)
    }
    assert.deepEqual(bad, [], 'fills used as text: use the text form (var(--aidlc-run-text), ok-text, bad-text, wait)')
  })
  it('the text forms are derived (no app alias of their own) and mix toward the inks', () => {
    for (const name of ['run-text', 'ok-text', 'bad-text', 'wait']) {
      const t = TOKENS.find(x => x.name === name)
      assert.ok(t?.text, `${name} is a text form`)
      if (t.text.app < 100) assert.ok(tokenValue(t).includes('var(--dsw-alias-label-primary,'), `${name} mixes toward the app ink`)
      if (t.text.all < 100) assert.ok(tokenValue(t).endsWith('var(--aidlc-ink))'), `${name} mixes toward the pane ink`)
    }
  })
})
