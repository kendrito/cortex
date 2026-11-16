/**
 * The pane's design tokens (FINAL-DESIGN 2, mockup `:root`). Every colour, shadow, font, radius and
 * easing the pane sheet uses is one of these; the component sheets name them in the mockup's own
 * vocabulary (`var(--surface)`) and `scopeCss` turns that into `var(--aidlc-surface)`.
 *
 * Each token resolves, in order: the app theme alias (`--dsw-alias-*`, Cortex), the host stand-in of the
 * stand-alone harness (the mockup's unprefixed name, which `dev/index.html` defines for both themes),
 * then a pane-local value. A state tint the theme lacks (`run-soft`, `ok-soft`, ...) is derived from its
 * base colour with `color-mix`, so it follows the theme (FINAL-DESIGN 2: "define once as a pane-local
 * property"). The pane sheet itself has no theme selectors.
 *
 * `light` and `dark` are the mockup's values, kept for the token table test and for the in-app parity
 * round (A09, wave 9), which confirms the alias mapping against the real theme.
 *
 * Two families are computed rather than aliased (adversarial round 1, P6-1 and the light surfaces):
 * - `surface-2` and `surface-3` are the ink mixed into the surface (4 % and 8 %): the app's
 *   `--dsw-alias-bg-layer-1/2` equal `bg-base` (white) in the light theme, so recessed groups and every
 *   hover fill vanished. The harness keeps the mockup values through its stand-ins. The mix sits in its
 *   own property with the mockup pair as a static `light-dark()` fallback (`fallback`, live scenario
 *   L3-av1; it follows the app theme, whose `color-scheme` Cortex sets on the document root), and the token
 *   is registered as a colour with a translucent neutral initial value, so an unusable ink or surface value
 *   can never leave a recessed group without a background.
 * - State colours used as text (FINAL-DESIGN 13: "state colours used for text use the darker values,
 *   fills use the fill values") are `run-text`, `ok-text`, `bad-text` and `wait` (the mockup's text form
 *   of wait). The app theme's state aliases are fill colours (green-500 is 2.3:1 on white), so in the app
 *   they are first mixed toward the app's ink (`app` %), then every theme mixes toward the pane ink
 *   (`all` %), which is what the mockup's own values need on hover fills and soft cards. In the harness
 *   the first mix has the same colour on both sides (no app ink alias), so only `all` applies. The
 *   percentages give at least 4.6:1 on surface, surface-2, surface-3 and every soft card in both app
 *   themes and both mockup themes (test/pane-shell/contrast.spec.ts reads the real theme file).
 *   Tertiary text (`ink-3`) is a text form too (H5-7): the theme and mockup values are 3.7:1 to 3.9:1 on
 *   white, so it is mixed toward the pane ink; `ink-3-mark` keeps the unmixed value for marks that are
 *   not text (the dashed unknown outlines).
 */

export interface TokenDef {
  /** Mockup name, without the leading dashes. */
  name: string
  /** Mockup light and dark values (reference; `dark` is null when the mockup uses one value). */
  light: string
  dark: string | null
  /** App theme alias tried first, or null when the theme has none. */
  alias: string | null
  /** Pane-local value when neither the alias nor the harness stand-in is defined. */
  local: string
  meaning: string
  /**
   * A text form: the resolved value is mixed toward the app ink (`app` %, app theme only) and then toward
   * the pane ink (`all` %, every theme), so it meets 4.5:1 where the theme's value is a fill colour.
   */
  text?: { app: number; all: number }
  /**
   * A static last resort for a computed `local` value (live scenario L3-av1). The computed value moves to
   * its own property `--aidlc-<name>-mix`; the token reads `var(--aidlc-<name>-mix, light-dark(light, dark))`.
   * When the ink or the surface the mix names is undefined or cyclic, the mix property is the
   * guaranteed-invalid value and the `var()` fallback applies: the token can never resolve to nothing
   * (which drew a recessed group as no background at all). `light-dark()` follows the used `color-scheme`,
   * which Cortex sets on the document root from the active theme (ui-layout theme presenter, at boot and on
   * every theme change), so in the app this is the mockup pair of the app's own theme.
   * `initial` is the value of the `<color>` registration (`tokenRegistrations`): the only value left when the
   * ink or surface is defined but is not a colour (the mix is then invalid at computed-value time, so the
   * token inherits, and above the pane root that is the initial value). It cannot be `light-dark()` (an
   * initial value must be computationally independent), so it is a translucent neutral that reads as a
   * recessed level over both a light and a dark surface: in that same failure the text colour inherits the
   * app's label colour, which stays readable on it in both app themes.
   */
  fallback?: { light: string; dark: string; initial: string }
}

const mix = (base: string, pct: number): string => `color-mix(in srgb,var(--aidlc-${base}) ${String(pct)}%,transparent)`
/** A recessed level: the pane ink mixed into the pane surface. */
const recess = (pct: number): string => `color-mix(in srgb,var(--aidlc-ink) ${String(pct)}%,var(--aidlc-surface))`
/** The app theme's primary label, the ink the `text` mix moves toward first (absent in the harness). */
const APP_INK_ALIAS = '--dsw-alias-label-primary'

export const TOKENS: readonly TokenDef[] = [
  { name: 'font', light: '"Segoe UI Variable Text","Segoe UI",-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,system-ui,sans-serif', dark: null, alias: '--cortex-font-sans', local: '"Segoe UI Variable Text","Segoe UI",-apple-system,BlinkMacSystemFont,"SF Pro Text",Inter,system-ui,sans-serif', meaning: 'UI text face' },
  { name: 'font-display', light: '"Segoe UI Variable Display","Segoe UI",-apple-system,"SF Pro Display",Inter,system-ui,sans-serif', dark: null, alias: '--cortex-font-display', local: '"Segoe UI Variable Display","Segoe UI",-apple-system,"SF Pro Display",Inter,system-ui,sans-serif', meaning: 'titles and figures' },
  { name: 'font-code', light: 'ui-monospace,"Cascadia Mono",Consolas,"SF Mono",monospace', dark: null, alias: '--cortex-font-mono', local: 'ui-monospace,"Cascadia Mono",Consolas,"SF Mono",monospace', meaning: 'unit names, paths, commands' },
  { name: 'surface', light: '#FFFFFF', dark: '#141A22', alias: '--dsw-alias-bg-base', local: '#FFFFFF', meaning: 'pane' },
  { name: 'surface-2', light: '#F5F7FA', dark: '#19202A', alias: null, local: recess(4), fallback: { light: '#F5F7FA', dark: '#19202A', initial: '#8080801A' }, meaning: 'recessed groups (ink 4 % into the surface)' },
  { name: 'surface-3', light: '#ECF0F5', dark: '#202834', alias: null, local: recess(8), fallback: { light: '#ECF0F5', dark: '#202834', initial: '#80808029' }, meaning: 'hover, pressed chips (ink 8 % into the surface)' },
  { name: 'ink', light: '#17202B', dark: '#E6EBF2', alias: '--dsw-alias-label-primary', local: '#17202B', meaning: 'primary text' },
  { name: 'ink-2', light: '#4A5767', dark: '#A8B3C1', alias: '--dsw-alias-label-secondary', local: '#4A5767', meaning: 'secondary text' },
  { name: 'ink-3', light: '#768292', dark: '#7C8898', alias: '--dsw-alias-label-tertiary', local: '#768292', text: { app: 100, all: 74 }, meaning: 'tertiary text: meta lines, clock times, hints (mixed toward the inks to 4.5:1, H5-7)' },
  { name: 'ink-3-mark', light: '#768292', dark: '#7C8898', alias: '--dsw-alias-label-tertiary', local: 'var(--ink-3,#768292)', meaning: 'pane addition (H5-7): the unmixed tertiary value for marks that are not text (dashed unknown outlines)' },
  { name: 'line', light: 'rgba(23,32,43,.11)', dark: 'rgba(230,235,242,.09)', alias: '--dsw-alias-border-l1', local: mix('ink', 11), meaning: '0.5 px hairlines' },
  { name: 'line-2', light: 'rgba(23,32,43,.2)', dark: 'rgba(230,235,242,.18)', alias: '--dsw-alias-border-l2', local: mix('ink', 20), meaning: 'inactive marks' },
  { name: 'run', light: '#3F5BEA', dark: '#7D93FF', alias: '--dsw-alias-state-business-primary', local: '#3F5BEA', meaning: 'working, checking, selection, focus (fill)' },
  { name: 'run-text', light: '#3F5BEA', dark: '#7D93FF', alias: null, local: 'var(--aidlc-run)', text: { app: 82, all: 100 }, meaning: 'run as text: links, live names, running status words' },
  { name: 'run-soft', light: 'rgba(63,91,234,.10)', dark: 'rgba(125,147,255,.13)', alias: null, local: mix('run', 11), meaning: 'run tint' },
  { name: 'run-line', light: 'rgba(63,91,234,.34)', dark: 'rgba(125,147,255,.42)', alias: null, local: mix('run', 38), meaning: 'live edges' },
  { name: 'ok', light: '#1E8A62', dark: '#4CC496', alias: '--dsw-alias-state-success-primary', local: '#1E8A62', meaning: 'passed, proven, complete (fill)' },
  { name: 'ok-text', light: '#1E8A62', dark: '#4CC496', alias: null, local: 'var(--aidlc-ok)', text: { app: 68, all: 84 }, meaning: 'ok as text: passed status words' },
  { name: 'ok-soft', light: 'rgba(30,138,98,.11)', dark: 'rgba(76,196,150,.13)', alias: null, local: mix('ok', 12), meaning: 'done card surface' },
  { name: 'wait', light: '#A9680A', dark: '#E9AE4B', alias: '--dsw-alias-state-warn-label', local: '#A9680A', text: { app: 73, all: 87 }, meaning: 'needs a person (text)' },
  { name: 'wait-fill', light: '#D79A2B', dark: '#E3A33B', alias: '--dsw-alias-state-warn-primary', local: '#D79A2B', meaning: 'needs a person, soft warning, parked (fill)' },
  { name: 'wait-soft', light: 'rgba(215,154,43,.14)', dark: 'rgba(233,174,75,.14)', alias: null, local: mix('wait-fill', 14), meaning: 'approval card surface' },
  { name: 'bad', light: '#C5344E', dark: '#F06B82', alias: '--dsw-alias-state-error-primary', local: '#C5344E', meaning: 'failed (fill)' },
  { name: 'bad-text', light: '#C5344E', dark: '#F06B82', alias: null, local: 'var(--aidlc-bad)', text: { app: 89, all: 98 }, meaning: 'bad as text: failed status words' },
  { name: 'bad-soft', light: 'rgba(197,52,78,.10)', dark: 'rgba(240,107,130,.13)', alias: null, local: mix('bad', 11), meaning: 'problem card surface' },
  { name: 'idle', light: '#B5BDC8', dark: '#4A5564', alias: '--dsw-alias-state-idle-primary', local: '#B5BDC8', meaning: 'pending marks' },
  { name: 'idle-soft', light: 'rgba(23,32,43,.06)', dark: 'rgba(230,235,242,.06)', alias: null, local: mix('ink', 6), meaning: 'pending fills' },
  { name: 'idle-mark', light: 'rgba(23,32,43,.13)', dark: 'rgba(230,235,242,.13)', alias: null, local: mix('ink', 13), meaning: 'pending ring segment stroke' },
  { name: 'orbit', light: 'rgba(63,91,234,.13)', dark: 'rgba(125,147,255,.14)', alias: null, local: mix('run', 13), meaning: 'map orbit guides' },
  { name: 'shadow', light: '0 0 0 .5px rgba(23,32,43,.10),0 1px 2px rgba(23,32,43,.05),0 10px 30px rgba(23,32,43,.07)', dark: '0 0 0 .5px rgba(230,235,242,.09),0 1px 2px rgba(0,0,0,.3),0 12px 32px rgba(0,0,0,.28)', alias: null, local: '0 0 0 .5px rgba(23,32,43,.10),0 1px 2px rgba(23,32,43,.05),0 10px 30px rgba(23,32,43,.07)', meaning: 'elevation (popover, tooltip, toast)' },
  { name: 'shadow-soft', light: '0 0 0 .5px rgba(23,32,43,.08),0 1px 2px rgba(23,32,43,.04)', dark: '0 0 0 .5px rgba(230,235,242,.08),0 1px 2px rgba(0,0,0,.25)', alias: null, local: '0 0 0 .5px rgba(23,32,43,.08),0 1px 2px rgba(23,32,43,.04)', meaning: 'soft elevation (discs, chat bubbles)' },
  { name: 'core-shadow', light: '0 6px 22px rgba(23,32,43,.18)', dark: null, alias: null, local: '0 6px 22px rgba(23,32,43,.18)', meaning: 'orchestrator disc on the map (one value in both themes, as the mockup)' },
  { name: 'on-strong', light: '#FFFFFF', dark: '#0C1117', alias: '--dsw-alias-label-primary-foreground', local: 'var(--aidlc-surface)', meaning: 'text on a run-text or bad-text fill (timeline labels): white in light, near-black in dark' },
  { name: 'mask', light: '#000', dark: null, alias: null, local: '#000', meaning: 'opaque stop of the scroll-edge masks (alpha only, never drawn)' },
  { name: 'scrim', light: 'rgba(0,0,0,.24)', dark: 'rgba(0,0,0,.5)', alias: '--dsw-alias-bg-mask-1', local: 'rgba(0,0,0,.24)', meaning: 'pane addition (L1-av1): dims the pane beside the settings sheet; the app theme mask (light .24, dark .5)' },
  { name: 'ease', light: 'cubic-bezier(.2,.8,.2,1)', dark: null, alias: null, local: 'cubic-bezier(.2,.8,.2,1)', meaning: 'default easing' },
  { name: 'r-panel', light: '28px', dark: null, alias: null, local: '28px', meaning: 'panel radius' },
  { name: 'r-card', light: '20px', dark: null, alias: null, local: '20px', meaning: 'card radius (composer)' },
  { name: 'r-group', light: '16px', dark: null, alias: null, local: '16px', meaning: 'Now card and grouped blocks' },
  { name: 'r-ctl', light: '12px', dark: null, alias: null, local: '12px', meaning: 'controls' },
  { name: 'r-sm', light: '8px', dark: null, alias: null, local: '8px', meaning: 'chips and tabs' },
]

export const TOKEN_NAMES: ReadonlySet<string> = new Set(TOKENS.map(t => t.name))

/** Custom properties the components set inline (prefixed like the tokens): track columns, edge length, label widths. */
export const LOCAL_PROPERTIES: readonly string[] = ['n', 'len', 'stw', 'agw', 'lw', 'rw']

/** The property that holds a computed `local` value of a token with a static `fallback`. */
export const mixProperty = (t: TokenDef): string => `--aidlc-${t.name}-mix`

/**
 * The pane-local end of the chain: the `local` value, or for a token with a static `fallback` its mix
 * property with the static pair as that `var()`'s fallback.
 */
function localValue(t: TokenDef): string {
  return t.fallback ? `var(${mixProperty(t)},light-dark(${t.fallback.light},${t.fallback.dark}))` : t.local
}

/** The value before any text mix: alias, then the harness stand-in, then the pane-local value. */
export function rawTokenValue(t: TokenDef): string {
  const host = `var(--${t.name},${localValue(t)})`
  return t.alias ? `var(${t.alias},${host})` : host
}

/** One token's resolved value: the raw chain, mixed toward the inks when the token is a text form. */
export function tokenValue(t: TokenDef): string {
  const raw = rawTokenValue(t)
  if (!t.text) return raw
  const { app, all } = t.text
  // in the harness the app ink alias is absent, so this mix is the raw colour with itself
  const inApp = app >= 100 ? raw : `color-mix(in srgb,${raw} ${String(app)}%,var(${APP_INK_ALIAS},${raw}))`
  return all >= 100 ? inApp : `color-mix(in srgb,${inApp} ${String(all)}%,var(--aidlc-ink))`
}

/** Every custom property the token block declares, in order: each token, preceded by its mix property when it has a static fallback. */
export function tokenDeclarations(): readonly (readonly [string, string])[] {
  const out: [string, string][] = []
  for (const t of TOKENS) {
    if (t.fallback) out.push([mixProperty(t), t.local])
    out.push([`--aidlc-${t.name}`, tokenValue(t)])
  }
  return out
}

/**
 * Tokens with a static fallback are also registered as colours, inherited, with `fallback.initial` (a
 * translucent neutral that works over a light and a dark surface) as the initial value. That catches what a
 * `var()` fallback cannot: an ink or surface that is defined but is not a colour leaves the mix a valid token
 * list for an unregistered property, and only a typed property turns it into "invalid at computed-value time"
 * (then it inherits, and above the pane root it is the initial value). Registered once per document with the
 * sheet; light DOM only (the pane sheet goes in `head`).
 */
export function tokenRegistrations(): string {
  return TOKENS.map(t => t.fallback ? `@property --aidlc-${t.name}{syntax:"<color>";inherits:true;initial-value:${t.fallback.initial}}` : '').join('')
}

/** The declarations, on the pane root and the tab chip (which the host draws outside the pane), then the colour registrations. */
export function tokenCss(): string {
  return `:where(.aidlc-root,.aidlc-chip){${tokenDeclarations().map(([p, v]) => `${p}:${v};`).join('')}}${tokenRegistrations()}`
}
