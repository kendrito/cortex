/**
 * A small tolerant lexer for the outline scanners, BM25 and C-family macro handling. It never
 * throws: unterminated strings and comments run to the end of the text. Offsets are JavaScript
 * string indexes, so they agree with tree-sitter's `startIndex` in web-tree-sitter.
 */

export type Profile = 'c' | 'rust' | 'js' | 'go' | 'python'

export type TokenKind = 'id' | 'num' | 'str' | 'chr' | 'com' | 'op' | 'pp'
export interface Token { k: TokenKind; t: string; s: number; e: number }

const isIdStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127
const isIdPart = (c: number): boolean => isIdStart(c) || (c >= 48 && c <= 57)
const isDigit = (c: number): boolean => c >= 48 && c <= 57

const OPS3 = ['>>=', '<<=', '...', '->*', '**=', '===', '!==', '<=>', '//=']
const OPS2 = ['::', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**', '?.', '??', ':=', '..']

/** Tokenize a whole text for a language profile. */
export function lex(text: string, profile: Profile): Token[] {
  const out: Token[] = []
  const n = text.length
  let i = 0
  let lineStart = true // only blanks so far on this line (C preprocessor lines)
  const lastSignificant = (): Token | undefined => {
    for (let j = out.length - 1; j >= 0; j--) if (out[j]!.k !== 'com') return out[j]
    return undefined
  }
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 10) { lineStart = true; i++; continue }
    if (c === 32 || c === 9 || c === 13 || c === 12 || c === 11) { i++; continue }
    const start = i
    // C preprocessor line, with backslash continuations
    if (profile === 'c' && c === 35 && lineStart) {
      while (i < n) {
        const d = text.charCodeAt(i)
        if (d === 10) {
          let k = i - 1
          while (k > start && (text.charCodeAt(k) === 13 || text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) k--
          if (text.charCodeAt(k) === 92) { i++; continue }
          break
        }
        if (d === 47 && text.charCodeAt(i + 1) === 42) { // block comment inside a directive
          const close = text.indexOf('*/', i + 2)
          i = close < 0 ? n : close + 2
          continue
        }
        i++
      }
      out.push({ k: 'pp', t: text.slice(start, i), s: start, e: i })
      continue
    }
    lineStart = false
    // comments
    if (profile === 'python' && c === 35) {
      while (i < n && text.charCodeAt(i) !== 10) i++
      out.push({ k: 'com', t: text.slice(start, i), s: start, e: i })
      continue
    }
    if (profile !== 'python' && c === 47 && text.charCodeAt(i + 1) === 47) {
      while (i < n && text.charCodeAt(i) !== 10) i++
      out.push({ k: 'com', t: text.slice(start, i), s: start, e: i })
      continue
    }
    if (profile !== 'python' && c === 47 && text.charCodeAt(i + 1) === 42) {
      if (profile === 'rust') { // nested block comments
        let depth = 1
        i += 2
        while (i < n && depth > 0) {
          if (text.charCodeAt(i) === 47 && text.charCodeAt(i + 1) === 42) { depth++; i += 2 }
          else if (text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47) { depth--; i += 2 }
          else i++
        }
      } else {
        const close = text.indexOf('*/', i + 2)
        i = close < 0 ? n : close + 2
      }
      out.push({ k: 'com', t: text.slice(start, i), s: start, e: i })
      continue
    }
    // identifiers, with string prefixes (C++ raw strings, Rust raw/byte strings, Python prefixes)
    if (isIdStart(c)) {
      while (i < n && isIdPart(text.charCodeAt(i))) i++
      const word = text.slice(start, i)
      const next = text.charCodeAt(i)
      if (profile === 'c' && /^(?:u8|u|U|L)?R$/u.test(word) && next === 34) { i = cppRaw(text, i); out.push({ k: 'str', t: text.slice(start, i), s: start, e: i }); continue }
      if (profile === 'c' && /^(?:u8|u|U|L)$/u.test(word) && (next === 34 || next === 39)) { i = quoted(text, i, next); out.push({ k: next === 34 ? 'str' : 'chr', t: text.slice(start, i), s: start, e: i }); continue }
      if (profile === 'rust' && /^(?:r|br|cr)$/u.test(word) && (next === 34 || next === 35)) { const end = rustRaw(text, i); if (end > i) { i = end; out.push({ k: 'str', t: text.slice(start, i), s: start, e: i }); continue } }
      if (profile === 'rust' && (word === 'b' || word === 'c') && (next === 34 || next === 39)) { i = quoted(text, i, next); out.push({ k: next === 34 ? 'str' : 'chr', t: text.slice(start, i), s: start, e: i }); continue }
      if (profile === 'python' && /^(?:[rRbBuUfF]|[rR][bBfF]|[bBfF][rR])$/u.test(word) && (next === 34 || next === 39)) { i = pyString(text, i); out.push({ k: 'str', t: text.slice(start, i), s: start, e: i }); continue }
      out.push({ k: 'id', t: word, s: start, e: i })
      continue
    }
    if (isDigit(c) || (c === 46 && isDigit(text.charCodeAt(i + 1)))) {
      i++
      while (i < n) {
        const d = text.charCodeAt(i)
        if (isIdPart(d) || d === 46 || d === 39) { i++; continue }
        if ((d === 43 || d === 45) && /[eEpP]/u.test(text[i - 1] ?? '') && !/^0[xX]/u.test(text.slice(start, i))) { i++; continue }
        if ((d === 43 || d === 45) && /[pP]/u.test(text[i - 1] ?? '')) { i++; continue }
        break
      }
      out.push({ k: 'num', t: text.slice(start, i), s: start, e: i })
      continue
    }
    // strings and characters
    if (c === 34) {
      if (profile === 'python') i = pyString(text, i)
      else i = quoted(text, i, 34)
      out.push({ k: 'str', t: text.slice(start, i), s: start, e: i })
      continue
    }
    if (c === 39) {
      if (profile === 'python' || profile === 'js') { i = profile === 'python' ? pyString(text, i) : quoted(text, i, 39); out.push({ k: 'str', t: text.slice(start, i), s: start, e: i }); continue }
      if (profile === 'rust') { // a char literal or a lifetime
        const lifetime = /^'[A-Za-z_][A-Za-z0-9_]*(?!')/u.exec(text.slice(i, i + 64))
        if (lifetime !== null && text[i + lifetime[0].length] !== "'") { i += lifetime[0].length; out.push({ k: 'op', t: lifetime[0], s: start, e: i }); continue }
      }
      i = quoted(text, i, 39)
      out.push({ k: 'chr', t: text.slice(start, i), s: start, e: i })
      continue
    }
    if (c === 96 && (profile === 'js' || profile === 'go')) {
      i = profile === 'js' ? template(text, i) : (text.indexOf('`', i + 1) < 0 ? n : text.indexOf('`', i + 1) + 1)
      out.push({ k: 'str', t: text.slice(start, i), s: start, e: i })
      continue
    }
    if (c === 47 && profile === 'js' && regexAllowed(lastSignificant())) {
      const end = regex(text, i)
      if (end > i) { i = end; out.push({ k: 'str', t: text.slice(start, i), s: start, e: i }); continue }
    }
    // operators
    const three = text.slice(i, i + 3)
    const two = text.slice(i, i + 2)
    const op = OPS3.includes(three) ? three : OPS2.includes(two) ? two : text[i]!
    i += op.length
    out.push({ k: 'op', t: op, s: start, e: i })
  }
  return out
}

function quoted(text: string, at: number, quote: number): number {
  let i = at + 1
  while (i < text.length) {
    const d = text.charCodeAt(i)
    if (d === 92) { i += 2; continue }
    if (d === quote) return i + 1
    if (d === 10 && quote === 39) return i // an unterminated char literal stops at the line end
    i++
  }
  return text.length
}

function cppRaw(text: string, quoteAt: number): number {
  const open = text.indexOf('(', quoteAt + 1)
  if (open < 0 || open - quoteAt > 17) return quoted(text, quoteAt, 34)
  const delim = text.slice(quoteAt + 1, open)
  const close = text.indexOf(`)${delim}"`, open + 1)
  return close < 0 ? text.length : close + delim.length + 2
}

function rustRaw(text: string, at: number): number {
  let i = at
  let hashes = 0
  while (text.charCodeAt(i) === 35) { hashes++; i++ }
  if (text.charCodeAt(i) !== 34) return at
  const close = text.indexOf(`"${'#'.repeat(hashes)}`, i + 1)
  return close < 0 ? text.length : close + 1 + hashes
}

function pyString(text: string, at: number): number {
  const q = text[at]!
  if (text.slice(at, at + 3) === q.repeat(3)) {
    let i = at + 3
    while (i < text.length) {
      if (text.charCodeAt(i) === 92) { i += 2; continue }
      if (text.slice(i, i + 3) === q.repeat(3)) return i + 3
      i++
    }
    return text.length
  }
  let i = at + 1
  while (i < text.length) {
    const d = text.charCodeAt(i)
    if (d === 92) { i += 2; continue }
    if (text[i] === q) return i + 1
    if (d === 10) return i
    i++
  }
  return text.length
}

function template(text: string, at: number): number {
  let i = at + 1
  while (i < text.length) {
    const d = text.charCodeAt(i)
    if (d === 92) { i += 2; continue }
    if (d === 96) return i + 1
    if (d === 36 && text.charCodeAt(i + 1) === 123) { // ${ ... } with nested braces and strings
      let depth = 1
      i += 2
      while (i < text.length && depth > 0) {
        const e = text.charCodeAt(i)
        if (e === 123) depth++
        else if (e === 125) depth--
        else if (e === 96) { i = template(text, i); continue }
        else if (e === 34 || e === 39) { i = quoted(text, i, e); continue }
        i++
      }
      continue
    }
    i++
  }
  return text.length
}

function regexAllowed(prev: Token | undefined): boolean {
  if (prev === undefined) return true
  if (prev.k === 'num' || prev.k === 'str') return false
  if (prev.k === 'id') return ['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await'].includes(prev.t)
  return ![')', ']', '}', '++', '--'].includes(prev.t)
}

function regex(text: string, at: number): number {
  let i = at + 1
  let cls = false
  while (i < text.length) {
    const d = text.charCodeAt(i)
    if (d === 10) return at
    if (d === 92) { i += 2; continue }
    if (d === 91) cls = true
    else if (d === 93) cls = false
    else if (d === 47 && !cls) {
      i++
      while (i < text.length && isIdPart(text.charCodeAt(i))) i++
      return i
    }
    i++
  }
  return at
}

/** The text with comments and string contents replaced by spaces (newlines kept), same length. */
export function mask(text: string, tokens: readonly Token[]): string {
  const chars = text.split('')
  for (const token of tokens) {
    if (token.k !== 'com' && token.k !== 'str' && token.k !== 'chr') continue
    for (let i = token.s; i < token.e; i++) if (chars[i] !== '\n') chars[i] = ' '
  }
  return chars.join('')
}

/** A C preprocessor macro definition. */
export interface MacroDef { name: string; params: string[] | null; body: string; line: number; offset: number }

/** Every `#define` in a token list (object-like: params null). */
export function macrosOf(tokens: readonly Token[], starts?: readonly number[]): MacroDef[] {
  const out: MacroDef[] = []
  for (const token of tokens) {
    if (token.k !== 'pp') continue
    const flat = token.t.replace(/\\\r?\n/gu, ' ').replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/\/\/.*$/u, '')
    const m = /^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(\(([^)]*)\))?(.*)$/su.exec(flat)
    if (m === null) continue
    const params = m[2] === undefined ? null : (m[3] ?? '').split(',').map(p => p.trim()).filter(p => p.length > 0)
    let line = 0
    if (starts !== undefined) {
      let lo = 0
      let hi = starts.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if ((starts[mid] ?? 0) <= token.s) lo = mid; else hi = mid - 1 }
      line = lo + 1
    }
    out.push({ name: m[1]!, params, body: (m[4] ?? '').trim(), line, offset: token.s })
  }
  return out
}

const CONTROL = /\b(?:if|else|for|while|do|switch|case|return|goto|break|continue|throw|try|catch|longjmp|setjmp|abort|exit|assert)\b/u

/** Standard C and C++ macros whose expansion is control flow. */
export const STD_CONTROL_MACROS: ReadonlySet<string> = new Set(['assert', 'setjmp', 'longjmp', 'va_start', 'va_end', 'va_arg', 'NDEBUG_ASSERT', 'static_assert_'])

/** A macro whose expansion contains control flow (B.3 "macro-heavy"). */
export function expandsToControlFlow(macro: MacroDef): boolean {
  return CONTROL.test(macro.body)
}

/**
 * C and C++: blank every use of an object-like macro whose expansion is empty (outside strings,
 * comments and directives), the way the preprocessor would, so a marker line such as
 * `PREFIX_CODE` does not turn the next declaration into a parse error. Lengths and newlines are
 * kept, so every offset and line stays valid.
 */
export function elideEmptyMacros(text: string, tokens: readonly Token[], extra: readonly MacroDef[] = []): string {
  const empty = new Set<string>()
  for (const macro of [...macrosOf(tokens), ...extra]) if (macro.params === null && macro.body.length === 0) empty.add(macro.name)
  if (empty.size === 0) return text
  let out = ''
  let at = 0
  for (const token of tokens) {
    if (token.k !== 'id' || !empty.has(token.t)) continue
    out += text.slice(at, token.s) + ' '.repeat(token.e - token.s)
    at = token.e
  }
  return at === 0 ? text : out + text.slice(at)
}
