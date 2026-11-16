/**
 * Turns a sheet written in the mockup's vocabulary into the pane's scoped names (requests/A04.md item 2,
 * the same mapping as `cortex-next/parity/lib.cjs translate`):
 *
 *   .x            ->  .aidlc-x
 *   #x            ->  [data-aidlc-id="x"]     (ids are not unique when two panes mount)
 *   --x           ->  --aidlc-x               (tokens and the few inline custom properties)
 *   @keyframes x  ->  @keyframes aidlc-x      (and every `animation` that names it)
 *   container pane / det  ->  aidlc-pane / aidlc-det
 *
 * Strings and `url(...)` are left alone. Comments are dropped. Colour literals are not allowed in the
 * component sheets (token table test), so a `#fff` can never be mistaken for an id.
 */

export const KEYFRAMES = ['pulse', 'ncIn', 'spin', 'ripple', 'swapIn', 'draw', 'blink'] as const
const CONTAINERS = ['pane', 'det'] as const

const kf = new RegExp(`\\b(${KEYFRAMES.join('|')})\\b`, 'gu')

function scopePlain(part: string): string {
  return part
    .replace(/@keyframes\s+([A-Za-z_][\w-]*)/gu, (_m, name: string) => `@keyframes aidlc-${name}`)
    .replace(/(animation(?:-name)?\s*:\s*)([^;}]+)/gu, (_m, head: string, value: string) => head + value.replace(kf, 'aidlc-$1'))
    .replace(/(@container\s+)([A-Za-z_][\w-]*)/gu, (m, head: string, name: string) => ((CONTAINERS as readonly string[]).includes(name) ? `${head}aidlc-${name}` : m))
    .replace(/(container-name\s*:\s*)([A-Za-z_][\w-]*)/gu, (m, head: string, name: string) => ((CONTAINERS as readonly string[]).includes(name) ? `${head}aidlc-${name}` : m))
    .replace(/--([A-Za-z][\w-]*)/gu, (_m, name: string) => `--aidlc-${name}`)
    .replace(/#([A-Za-z_][\w-]*)/gu, (_m, id: string) => `[data-aidlc-id="${id}"]`)
    // a class starts with a letter or "_", so decimals (".5px", "14.5px", ".2s") are never touched
    .replace(/\.([A-Za-z_][\w-]*)/gu, (_m, cls: string) => `.aidlc-${cls}`)
}

/** Scopes one sheet. Pure and deterministic; run once when the sheet is built. */
export function scopeCss(css: string): string {
  const src = css.replace(/\/\*[\s\S]*?\*\//gu, '')
  // keep strings and url(...) verbatim: split on them, scope the rest
  return src.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|url\([^)]*\))/u)
    .map((part, i) => (i % 2 === 1 ? part : scopePlain(part)))
    .join('')
    .replace(/\n\s*\n/gu, '\n')
    .trim()
}
