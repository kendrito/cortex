/**
 * Markdown helpers shared by the workspace parsers. They mirror the kit's own section walk
 * (`aidlc/cli/verifiers/_taskwalk.py`) so the pane and the gates agree on what a file says:
 * `## ` headings are whole lines, HTML comments are removed before a value is read, and a value
 * is the first non-blank, non-comment line under its heading. Pure, no Node imports.
 */

/** Text as the parsers read it: no UTF-8 byte order mark, `\n` line ends, common mojibake repaired. */
export function normalizeText(raw: string): string {
  let text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (text.includes('\r')) text = text.replace(/\r\n?/gu, '\n')
  // Kit templates read as Windows-1252 and written back as UTF-8 turn dashes and arrows into
  // three-character sequences ("â€”"). Repair the few the templates use so headings still split.
  if (text.includes('â€') || text.includes('â†')) {
    text = text
      .replace(/â€”/gu, '—')
      .replace(/â€“/gu, '–')
      .replace(/â€™/gu, '’')
      .replace(/â€œ/gu, '“')
      .replace(/â€\u009d/gu, '”')
      .replace(/â†’/gu, '→')
  }
  return text
}

const COMMENT = /<!--[\s\S]*?(?:-->|$)/gu

/** Remove `<!-- ... -->` regions, multi-line ones included; an unclosed comment runs to the end. */
export function stripComments(text: string): string {
  return text.includes('<!--') ? text.replace(COMMENT, '') : text
}

export interface Section { heading: string; level: number; body: string; line: number }

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*$/u

/**
 * Every heading of the given levels with the text up to the next heading of the same or a higher
 * level. Headings inside fenced code blocks are not headings.
 */
export function sections(text: string, levels: readonly number[] = [2]): Section[] {
  const lines = text.split('\n')
  const found: { heading: string; level: number; line: number }[] = []
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fenceMatch = /^[ \t]{0,3}(```|~~~)/u.exec(line)
    if (fenceMatch !== null) {
      if (fence === null) fence = fenceMatch[1]!
      else if (fenceMatch[1] === fence) fence = null
      continue
    }
    if (fence !== null) continue
    const match = HEADING.exec(line)
    if (match !== null) found.push({ heading: match[2]!.trim(), level: match[1]!.length, line: i })
  }
  const out: Section[] = []
  for (let k = 0; k < found.length; k++) {
    const head = found[k]!
    if (!levels.includes(head.level)) continue
    let end = lines.length
    for (let j = k + 1; j < found.length; j++) {
      if (found[j]!.level <= head.level) { end = found[j]!.line; break }
    }
    out.push({ heading: head.heading, level: head.level, line: head.line, body: lines.slice(head.line + 1, end).join('\n') })
  }
  return out
}

/** `## heading` bodies by exact heading text (first one wins, as in the kit's dict). */
export function sectionMap(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const section of sections(text, [2])) {
    if (!map.has(section.heading)) map.set(section.heading, section.body)
  }
  return map
}

/** The first non-blank, non-comment line of a section body; a leading `- ` is dropped. */
export function firstValue(body: string | undefined): string {
  if (body === undefined) return ''
  for (const raw of stripComments(body).split('\n')) {
    const line = raw.trim()
    if (line.length === 0) continue
    return line.startsWith('- ') ? line.slice(2).trim() : line
  }
  return ''
}

/** Bullet items of a section body (comments removed), text only, in order. */
export function bullets(body: string | undefined): string[] {
  if (body === undefined) return []
  const out: string[] = []
  for (const raw of stripComments(body).split('\n')) {
    const match = /^\s*[-*+]\s+(.*\S)\s*$/u.exec(raw)
    if (match !== null) out.push(match[1]!)
  }
  return out
}

/** Cells of each `| ... |` line; separator rows are returned too (callers skip them). */
export function tableRows(body: string): string[][] {
  const rows: string[][] = []
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (line.length < 2 || !line.startsWith('|') || !line.endsWith('|')) continue
    rows.push(line.slice(1, -1).split('|').map(cell => cell.trim()))
  }
  return rows
}

export const isSeparatorRow = (cells: readonly string[]): boolean => cells.length > 0 && cells.every(cell => /^:?-+:?$/u.test(cell))

/** Checkbox counts of `- [ ]` and `- [x]` lines (comments removed first). */
export function checkboxes(body: string): { done: number; total: number } {
  let done = 0
  let total = 0
  for (const raw of stripComments(body).split('\n')) {
    const match = /^\s*[-*+]\s*\[([ xX])\]/u.exec(raw)
    if (match === null) continue
    total++
    if (match[1] !== ' ') done++
  }
  return { done, total }
}

/** Inline text as plain text: whitespace collapsed, surrounding backticks and emphasis dropped. */
export function plain(text: string): string {
  let out = text.replace(/\s+/gu, ' ').trim()
  const wrapped = /^(`+|\*\*|__|\*|_)(.+)\1$/u.exec(out)
  if (wrapped !== null) out = wrapped[2]!.trim()
  return out
}

/**
 * Text cut to at most `max` UTF-16 units; a cut ends with an ellipsis and never splits a
 * surrogate pair.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  let end = Math.max(0, max - 1)
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return `${text.slice(0, end).trimEnd()}…`
}

/** Forward-slash form of a path, with no trailing slash (except a bare root). */
export function slashPath(path: string): string {
  const out = path.replace(/\\/gu, '/')
  return out.length > 1 && out.endsWith('/') && !/^[A-Za-z]:\/$/u.test(out) ? out.replace(/\/+$/u, '') : out
}

/** The last path segment (after `/` or `\`), with any `:line` suffix removed. */
export function baseName(path: string): string {
  const name = path.replace(/\\/gu, '/').split('/').pop() ?? ''
  return name.replace(/:\d+(?::\d+)?$/u, '')
}

/** Structural equality of JSON-like values (plain objects, arrays, primitives). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const key of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

/**
 * `next` with every part that equals the matching part of `prev` replaced by the `prev` object,
 * so unchanged blocks, tasks and gates keep their identity across builds. Arrays of objects
 * with an `id` or `key` are matched by that field; other arrays by position.
 */
export function reuse<T>(prev: unknown, next: T): T {
  if (prev === next) return next
  if (typeof prev !== 'object' || typeof next !== 'object' || prev === null || next === null) return next
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next
    const keyOf = (item: unknown): unknown => {
      if (typeof item !== 'object' || item === null) return undefined
      const record = item as Record<string, unknown>
      return record.id ?? record.key
    }
    const byKey = new Map<unknown, unknown>()
    for (const item of prev) {
      const key = keyOf(item)
      if (key !== undefined) byKey.set(key, item)
    }
    let same = prev.length === next.length
    const out = next.map((item: unknown, i: number) => {
      const key = keyOf(item)
      const match = key !== undefined && byKey.has(key) ? byKey.get(key) : prev[i]
      const merged = reuse(match, item)
      if (merged !== prev[i]) same = false
      return merged
    })
    return (same ? prev : out) as T
  }
  if (Array.isArray(prev)) return next
  const before = prev as Record<string, unknown>
  const after = next as Record<string, unknown>
  const keys = Object.keys(after)
  let same = keys.length === Object.keys(before).length
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    const merged = Object.prototype.hasOwnProperty.call(before, key) ? reuse(before[key], after[key]) : after[key]
    if (merged !== before[key] || !Object.prototype.hasOwnProperty.call(before, key)) same = false
    out[key] = merged
  }
  return (same ? prev : out) as T
}
