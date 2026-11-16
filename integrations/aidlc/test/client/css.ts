/**
 * A small CSS rule walker for the style lint (not a suite): every style rule with its selector, its
 * declarations and the at-rules around it, CSS nesting included. Enough for the pane's hand-written sheet;
 * not a general parser.
 */

export interface CssRule { selector: string; body: string; at: string[] }

export function cssRules(css: string): CssRule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//gu, '')
  const out: CssRule[] = []
  const stack: { head: string; rule: boolean; body: string }[] = []
  let buf = ''
  let quote: string | null = null
  for (const ch of src) {
    if (quote !== null) { buf += ch; if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue }
    if (ch === '{') {
      // declarations written before a nested rule belong to the parent rule
      const parts = buf.split(';')
      const head = parts.pop()!.trim()
      const top = stack[stack.length - 1]
      if (top !== undefined && top.rule) top.body += parts.join(';') + (parts.length ? ';' : '')
      stack.push({ head, rule: !head.startsWith('@'), body: '' })
      buf = ''
    } else if (ch === '}') {
      const top = stack.pop()
      if (top === undefined) { buf = ''; continue }
      if (top.rule) {
        top.body += buf
        const parents = stack.filter(s => s.rule).map(s => s.head)
        const selector = parents.length === 0 ? top.head : nest(parents, top.head)
        out.push({ selector, body: top.body.trim(), at: stack.filter(s => !s.rule).map(s => s.head) })
      }
      buf = ''
    } else buf += ch
  }
  return out
}

/** The selector of a nested rule: `&` replaced by the parent, else a descendant of it. */
function nest(parents: string[], head: string): string {
  let sel = parents[0]!
  for (const p of [...parents.slice(1), head]) sel = p.includes('&') ? p.replace(/&/gu, sel) : `${sel} ${p}`
  return sel
}

/** Declarations of a rule body as [property, value] pairs (lower-case properties). */
export function declarations(body: string): [string, string][] {
  const out: [string, string][] = []
  for (const part of body.split(';')) {
    const i = part.indexOf(':')
    if (i <= 0) continue
    out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim()])
  }
  return out
}

/** Every selector of a selector list (commas outside parentheses). */
export function selectorList(selector: string): string[] {
  const out: string[] = []
  let depth = 0, cur = ''
  for (const ch of selector) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim() !== '') out.push(cur.trim())
  return out
}
