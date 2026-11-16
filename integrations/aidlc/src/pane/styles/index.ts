/**
 * The pane's one injected style sheet (MASTER-PLAN A.7, C.1 "the mockup <style> block -> pane/styles"):
 * tokens, base, then one block per part, reduced motion last. Built once, injected once per document.
 */

import { BASE_CSS, REDUCED_CSS } from './base.js'
import { DETAILS_CSS, FULL_CSS, MAP_CSS, TIMELINE_CSS } from './full.js'
import { LANES_CSS } from './lanes.js'
import { CAMPAIGN_CSS, CHAT_CSS, SETTINGS_CSS, STATES_CSS } from './parts.js'
import { scopeCss } from './scope.js'
import { SHELL_CSS } from './shell.js'
import { tokenCss } from './tokens.js'

export { cx, aid, idSel, clsSel, cssVars, PREFIX } from './cls.js'
export { scopeCss, KEYFRAMES } from './scope.js'
export { TOKENS, TOKEN_NAMES, LOCAL_PROPERTIES, tokenCss, tokenDeclarations, tokenRegistrations, tokenValue, rawTokenValue, mixProperty, type TokenDef } from './tokens.js'

/** The component sheets in mockup vocabulary, in cascade order (the token table test reads these). */
export const SHEETS: readonly { name: string; css: string }[] = [
  { name: 'base', css: BASE_CSS },
  { name: 'shell', css: SHELL_CSS },
  { name: 'lanes', css: LANES_CSS },
  { name: 'details', css: DETAILS_CSS },
  { name: 'full', css: FULL_CSS },
  { name: 'map', css: MAP_CSS },
  { name: 'timeline', css: TIMELINE_CSS },
  { name: 'chat', css: CHAT_CSS },
  { name: 'campaign', css: CAMPAIGN_CSS },
  { name: 'states', css: STATES_CSS },
  { name: 'settings', css: SETTINGS_CSS },
  { name: 'reduced', css: REDUCED_CSS },
]

let built: string | null = null
/** The whole sheet: tokens, then every component sheet scoped. */
export function paneCss(): string {
  if (built === null) built = [tokenCss(), ...SHEETS.map(s => scopeCss(s.css))].join('\n')
  return built
}

export const STYLE_ATTR = 'data-aidlc-pane-styles'

/** Injects the sheet into a document once (every pane on the page shares it). Returns the element. */
export function injectPaneStyles(doc: Document): HTMLStyleElement {
  const have = doc.head.querySelector<HTMLStyleElement>(`style[${STYLE_ATTR}]`)
  if (have !== null) return have
  const el = doc.createElement('style')
  el.setAttribute(STYLE_ATTR, '')
  el.textContent = paneCss()
  doc.head.appendChild(el)
  return el
}
