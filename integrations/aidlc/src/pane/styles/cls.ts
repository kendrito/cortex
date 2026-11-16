/**
 * Markup names for the pane components (requests/A04.md item 2): every mockup class `x` is written
 * `aidlc-x`, every mockup id `x` becomes `data-aidlc-id="x"`. Components write the mockup's own class
 * lists through `cx`, so the markup reads like the mockup and the probes find it.
 */

import type { CSSProperties } from 'react'

export const PREFIX = 'aidlc-'

/**
 * Class list in mockup names: `cx('btn', primary && 'primary')` gives "aidlc-btn aidlc-primary".
 * Each argument may hold several space-separated names; falsy arguments are skipped.
 */
export function cx(...names: (string | false | null | undefined | 0)[]): string {
  let out = ''
  for (const n of names) {
    if (!n) continue
    for (const part of n.split(' ')) if (part !== '') out += (out === '' ? '' : ' ') + PREFIX + part
  }
  return out
}

/** The id attribute in mockup names: `{...aid('r-now')}`. */
export function aid(id: string): { 'data-aidlc-id': string } {
  return { 'data-aidlc-id': id }
}

/** A selector for a mockup id inside the pane: `[data-aidlc-id="r-now"]`. */
export function idSel(id: string): string {
  return `[data-aidlc-id="${id}"]`
}

/**
 * Inline custom properties in mockup names, prefixed like the sheet: `cssVars({ n: 9 })` gives
 * `{ '--aidlc-n': '9' }` (track columns, edge length, map label widths).
 */
export function cssVars(vars: Readonly<Record<string, string | number>>, extra?: CSSProperties): CSSProperties {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(vars)) out[`--${PREFIX}${k}`] = String(v)
  return { ...extra, ...out } as CSSProperties
}

/** A selector for a mockup class: `.aidlc-lane-h`. */
export function clsSel(name: string): string {
  return `.${PREFIX}${name}`
}
