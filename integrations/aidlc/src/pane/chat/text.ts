/**
 * Text helpers of the mini chat: the short argument summary of a tool row (the argument part of
 * `describeTool` in the progress board, MASTER-PLAN A.7), the compact form of message text (plain text and
 * inline code, light markdown marks taken out; code blocks, images and diffs stay in the main chat) and the
 * field's height rule.
 * Pure functions, no DOM reads except `autoGrow` and `growIfShown`, which run in the field's layout and
 * passive effects only (never in render).
 */

/** Longest argument summary on a tool row; the row is one line, so a long path keeps its file name only. */
export const SUMMARY_MAX = 48

function str(v: unknown): string { return typeof v === 'string' ? v.trim() : '' }
function basename(path: string): string { return path.split(/[\\/]/u).pop() ?? path }
function clip(s: string, max = SUMMARY_MAX): string {
  const one = s.replace(/\s+/gu, ' ').trim()
  return one.length <= max ? one : `${one.slice(0, max - 1).trimEnd()}…`
}

/** Tool arguments as an object: raw JSON (complete or still streaming) or an object; anything else is {}. */
export function parseArgs(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw === 'object' && raw !== null) return raw as Record<string, unknown>
  if (typeof raw !== 'string' || raw === '') return {}
  try {
    const v: unknown = JSON.parse(raw)
    return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {}
  } catch {
    return {}   // still streaming or malformed: the row shows the name alone
  }
}

/**
 * The short argument part of a tool row ("read" + "export.ts"). Never a command line, file content or
 * output: a shell call shows its own description, a search its pattern, a file tool the file's name.
 */
export function toolSummary(name: string, raw: unknown): string {
  const a = parseArgs(raw)
  const file = basename(str(a.file_path) || str(a.path) || str(a.notebook_path))
  switch (name) {
    case 'bash': case 'pwsh': case 'shell': return clip(str(a.description))
    case 'glob': case 'grep': return clip(str(a.pattern))
    case 'subagent': case 'workflow': return clip(str(a.description) || str(a.name))
    case 'web_fetch': case 'fetch': { const u = str(a.url); return clip(u.replace(/^https?:\/\//u, '').split(/[?#]/u)[0] ?? '') }
    case 'web_search': return clip(str(a.query))
    case 'aidlc_check': return clip(str(a.gate) || (Array.isArray(a.ids) ? a.ids.filter(x => typeof x === 'string').join(', ') : ''))
    case 'aidlc_task': case 'aidlc_task_write': case 'aidlc_handoff': return typeof a.id === 'number' || typeof a.id === 'string' ? `Task ${String(a.id)}` : ''
    case 'campaign_unit': return clip(str(a.unit) || str(a.id))
  }
  if (file !== '') return clip(file)
  return clip(str(a.description))
}

/** One run of message text: plain, or `inline code`. */
export interface TextRun { code: boolean; text: string }

/** Code spans of one line as [open tick, close tick] index pairs (single backticks; an empty pair is no span). */
function codeSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  let i = 0
  while (i < text.length) {
    const open = text.indexOf('`', i)
    if (open < 0) break
    const close = text.indexOf('`', open + 1)
    if (close < 0) break
    // an empty pair is not a code span: both ticks stay plain text and the search goes on after them
    if (close > open + 1) spans.push([open, close])
    i = close + 1
  }
  return spans
}

const SPACE = /\s/u
const WORD = /[\p{L}\p{N}]/u
/** A masked code character: never a marker, never whitespace, never a word character. */
const MASK = '\u0000'

/** One emphasis delimiter: `**`, `__` or `*`, at `at` with `len` characters. */
interface Delim { kind: '**' | '__' | '*'; at: number; len: number; open: boolean; close: boolean }

/**
 * The emphasis delimiters of a masked line that may open or close a run (CommonMark flanking, simplified):
 * an opener is followed by a non-space, a closer preceded by one; `__` also needs a non-word character (or
 * the line edge) outside it, so `snake_case` and `__init__.py`-like names inside words stay as written. A
 * single `_` is never a marker (file and variable names), nor is a run of four or more asterisks.
 */
function delims(m: string): Delim[] {
  const out: Delim[] = []
  let i = 0
  while (i < m.length) {
    const ch = m[i]!
    if (ch !== '*' && ch !== '_') { i++; continue }
    let j = i
    while (j < m.length && m[j] === ch) j++
    const len = j - i
    const before = i > 0 ? m[i - 1]! : ' '
    const after = j < m.length ? m[j]! : ' '
    const escaped = before === '\\'
    const open = !escaped && !SPACE.test(after)
    const close = !escaped && !SPACE.test(before) && i > 0
    if (ch === '*' && len <= 3) {
      if (len >= 2) out.push({ kind: '**', at: i, len: 2, open, close })
      if (len !== 2) out.push({ kind: '*', at: len === 3 ? i + 2 : i, len: 1, open, close })
    } else if (ch === '_' && len === 2) {
      out.push({ kind: '__', at: i, len: 2, open: open && !WORD.test(before), close: close && !WORD.test(after) })
    }
    i = j
  }
  return out
}

/**
 * One line of message text as plain runs and `inline code` runs, with the light markdown of a reply taken
 * out (L9-aw1): `**bold**`, `__bold__` and `*em*` keep their words without the markers (the chat draws
 * plain text, as the mockup does), a leading `#` heading mark is dropped and `[text](url)` (or an image's
 * `![alt](url)`) shows its text. Code spans keep every character. Only CLOSED constructs change: an
 * unclosed backtick, emphasis marker or link (a stream still arriving) stays plain as written until it
 * closes, so text never jumps into a form and back while streaming. `marks: false` keeps everything but
 * the code spans as written (the person's own words).
 */
export function inlineRuns(text: string, marks = true): TextRun[] {
  const spans = codeSpans(text)
  const drop = new Uint8Array(text.length)   // 1: a character left out (a code tick or a marker)
  const code = new Uint8Array(text.length)   // 1: inside a code span; 2: a code tick (ends the run)
  for (const [o, c] of spans) { drop[o] = 1; drop[c] = 1; code[o] = 2; code[c] = 2; for (let k = o + 1; k < c; k++) code[k] = 1 }
  if (marks && /[*_#[]/u.test(text)) {
    let m = text
    if (spans.length > 0) { const a = text.split(''); for (const [o, c] of spans) for (let k = o; k <= c; k++) a[k] = MASK; m = a.join('') }
    // a heading mark at the start of the line ("## Plan" -> "Plan"); "#1" is not a heading
    const h = /^ {0,3}#{1,6}(?:[ \t]+|$)/u.exec(m)
    if (h) for (let k = 0; k < h[0].length; k++) drop[k] = 1
    // links and images: the text stays, the brackets, the "!" and the "(url)" go
    for (const l of m.matchAll(/(!?)\[([^\]\n]+)\]\(([^)\s]*)\)/gu)) {
      const at = l.index
      const textEnd = at + l[1]!.length + 1 + l[2]!.length
      for (let k = at; k < at + l[1]!.length + 1; k++) drop[k] = 1
      for (let k = textEnd; k < at + l[0].length; k++) drop[k] = 1
    }
    // emphasis: each closer takes the newest opener of its kind; a marker left unpaired stays
    const stack: Record<Delim['kind'], Delim[]> = { '**': [], '__': [], '*': [] }
    for (const d of delims(m)) {
      if (drop[d.at] === 1) continue
      const st = stack[d.kind]
      if (d.close && st.length > 0) {
        const o = st.pop()!
        for (let k = 0; k < o.len; k++) drop[o.at + k] = 1
        for (let k = 0; k < d.len; k++) drop[d.at + k] = 1
      } else if (d.open) st.push(d)
    }
  }
  const out: TextRun[] = []
  let cur: TextRun | null = null
  for (let k = 0; k < text.length; k++) {
    if (drop[k] === 1) { if (code[k] === 2) cur = null; continue }   // a tick starts or ends a code run
    const isCode = code[k] === 1
    if (!cur || cur.code !== isCode) { cur = { code: isCode, text: '' }; out.push(cur) }
    cur.text += text[k]!
  }
  return out
}

/** A message as one plain line: inline code without its backticks, markdown marks out, lines joined by a space. */
export function plainLine(text: string): string {
  const lines: string[] = []
  for (const line of text.split('\n')) lines.push(inlineRuns(line).map(r => r.text).join(''))
  return lines.join(' ').replace(/\s+/gu, ' ').trim()
}

/**
 * The compact form of an assistant or person message: fenced code blocks and diffs are dropped (they
 * only make sense in the main chat; `rich` says something was left out), blank-line runs collapse.
 */
export function compactText(text: string): { text: string; rich: boolean } {
  let rich = false
  const kept: string[] = []
  let fence = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/u.test(line)) { fence = !fence; rich = true; continue }
    if (fence) continue
    kept.push(line)
  }
  const out = kept.join('\n').replace(/\n{3,}/gu, '\n\n').trim()
  return { text: out, rich }
}

/** Field height (mockup autoGrow): one line (28 px) to five lines (103 px). */
export const FIELD_MIN = 28
export const FIELD_MAX = 103
export function fieldHeight(scrollHeight: number): number { return Math.min(FIELD_MAX, Math.max(FIELD_MIN, scrollHeight)) }

/** mockup autoGrow(t): measured after a commit (the field's effects), never in render. */
export function autoGrow(t: HTMLTextAreaElement): void {
  t.style.height = 'auto'
  t.style.height = `${String(fieldHeight(t.scrollHeight))}px`
}

/**
 * autoGrow for a field that is rendered; a field under `display:none` (its box is the 46 px bar) is left as
 * it is, because it has no height to read and a measure there would give one line whatever the draft holds.
 * Returns whether it measured.
 */
export function growIfShown(t: HTMLTextAreaElement | null): boolean {
  if (!t || t.getClientRects().length === 0) return false
  autoGrow(t)
  return true
}
