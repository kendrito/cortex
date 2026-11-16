/**
 * Tier 4 of the ladder: built-in outline scanners over the lexer's tokens. Always available, no
 * grammar, no tool. JavaScript and TypeScript (when the TypeScript compiler API is not
 * resolvable), Python, Go, and a brace-based fallback for C, C++ and Rust used only when the
 * tree-sitter files cannot be loaded. Calls are found lexically (`name(`, `obj.name(`,
 * `new Name(`) and resolved by scope and name, so the graph over-approximates.
 */

import { isTestPath } from '../lang.js'
import type { CallEdge, Definition, DefKind, Lang, TypeDef } from '../types.js'
import { basename, codeLines, countLines, dirname, joinPath, lineAt, lineStarts, posix, pushTo, sha256, stem } from '../util.js'
import type { Expr, FileFacts, RawCall, RawDef } from './facts.js'
import { emptyFacts } from './facts.js'
import { elideEmptyMacros, lex, macrosOf } from './lexer.js'
import type { Token } from './lexer.js'
import { rustModuleOf } from './rust.js'
import type { RustFacts } from './rust.js'

const VARIADIC = 255
const JS_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'typeof', 'return', 'await', 'yield', 'new', 'delete', 'void', 'do', 'else', 'super', 'import', 'export', 'class', 'extends', 'in', 'of', 'instanceof', 'throw', 'case', 'with', 'let', 'const', 'var', 'async', 'get', 'set', 'static', 'constructor', 'typeof'])
const C_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'alignof', 'decltype', 'static_assert', 'defined', 'else', 'do', 'case', 'throw', 'new', 'delete', 'typeid', 'noexcept', 'alignas', '__attribute__', 'requires'])
const GO_KEYWORDS = new Set(['if', 'for', 'switch', 'select', 'return', 'go', 'defer', 'func', 'range', 'case', 'else', 'make', 'new', 'len', 'cap', 'append', 'copy', 'delete', 'panic', 'recover', 'print', 'println', 'close'])
const PY_KEYWORDS = new Set(['if', 'elif', 'while', 'for', 'return', 'print', 'not', 'and', 'or', 'in', 'is', 'lambda', 'yield', 'await', 'assert', 'del', 'with', 'except', 'raise', 'import', 'from', 'class', 'def'])

/** One outline definition. */
export interface OutlineDef {
  name: string; container: string | null; kind: DefKind
  start: number; end: number; startIndex: number; endIndex: number
  min: number; max: number; parent: number | null; text: string; signature: string; cyclo: number
  bodyIndex: number                                    // offset where the body starts (calls are read from here)
  calls: { form: 'plain' | 'member' | 'new'; name: string; receiver: string | null; line: number; nargs: number }[]
}
export interface OutlineFile {
  file: string; lang: Lang; text: string; lines: number
  defs: OutlineDef[]; classes: { name: string; bases: string[]; start: number; end: number }[]
  imports: Map<string, { module: string; name: string }>  // local binding -> module path and exported name ('*' for a namespace)
  module: string                                       // package (Go) or module path (Python, JS) for qualified calls
  receivers: Map<number, string>                       // Go: def index -> receiver variable name
  specifiers?: string[]                                // JS: every module specifier as written (IndexedFile.includes)
}

/**
 * Every static module specifier of a JavaScript or TypeScript file as written, in first-seen
 * order: `import ... from 'x'`, `import 'x'`, `export ... from 'x'`, `require('x')` and
 * `import('x')` with a plain string literal. A member such as `a.require('x')` is not one.
 */
export function jsSpecifiers(tokens: readonly Token[]): string[] {
  const out = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.t
    if (t !== 'from' && t !== 'import' && t !== 'require') continue
    const prev = tokens[i - 1]?.t
    if (prev === '.' || prev === '?.') continue
    let str: Token | undefined
    if (t !== 'require' && tokens[i + 1]?.k === 'str') str = tokens[i + 1]
    else if (t !== 'from' && tokens[i + 1]?.t === '(' && tokens[i + 3]?.t === ')') str = tokens[i + 2]
    if (str?.k === 'str' && (str.t.startsWith("'") || str.t.startsWith('"')) && str.t.length >= 2) out.add(str.t.slice(1, -1))
  }
  return [...out]
}

const significant = (tokens: Token[]): Token[] => tokens.filter(t => t.k !== 'com')

/** JavaScript template literals: the code inside `${ }` is code (calls in it count), the rest stays a string. */
function expandTemplates(tokens: Token[], text: string, depth = 0): Token[] {
  if (depth > 4) return tokens
  const out: Token[] = []
  for (const token of tokens) {
    out.push(token)
    if (token.k !== 'str' || !token.t.startsWith('`')) continue
    let i = token.s + 1
    while (i < token.e - 1) {
      const c = text.charCodeAt(i)
      if (c === 92) { i += 2; continue }
      if (c === 36 && text.charCodeAt(i + 1) === 123) {
        let level = 1
        let j = i + 2
        while (j < token.e && level > 0) {
          const d = text.charCodeAt(j)
          if (d === 123) level++
          else if (d === 125) level--
          if (level > 0) j++
        }
        const inner = text.slice(i + 2, j)
        const sub = significant(lex(inner, 'js')).map(t => ({ ...t, s: t.s + i + 2, e: t.e + i + 2 }))
        out.push(...expandTemplates(sub, text, depth + 1))
        i = j + 1
        continue
      }
      i++
    }
  }
  return out
}

function matching(tokens: Token[], open: number): number {
  const o = tokens[open]!.t
  const c = o === '(' ? ')' : o === '[' ? ']' : o === '{' ? '}' : '>'
  let depth = 0
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i]!.t
    if (t === o) depth++
    else if (t === c) { depth--; if (depth === 0) return i }
  }
  return tokens.length - 1
}

/** Parameter arity from the tokens between two parentheses. */
function arity(tokens: Token[], open: number, close: number, skipSelf = false): { min: number; max: number } {
  if (close <= open + 1) return { min: 0, max: 0 }
  let depth = 0
  const params: Token[][] = [[]]
  for (let i = open + 1; i < close; i++) {
    const t = tokens[i]!
    if (t.t === '(' || t.t === '[' || t.t === '{' || t.t === '<') depth++
    else if (t.t === ')' || t.t === ']' || t.t === '}' || t.t === '>') depth--
    if (t.t === ',' && depth === 0) { params.push([]); continue }
    params[params.length - 1]!.push(t)
  }
  let list = params.filter(p => p.length > 0)
  // `self`, `&self`, `&mut self`, `&'a self`, `cls`, `this: T`
  if (skipSelf && list[0] !== undefined && list[0].some((t, i) => i < 4 && (t.t === 'self' || t.t === 'cls' || t.t === 'this'))) list = list.slice(1)
  if (list.length === 1 && list[0]!.length === 1 && list[0]![0]!.t === 'void') return { min: 0, max: 0 }
  let variadic = false
  let min = 0
  for (const p of list) {
    const text = p.map(t => t.t).join(' ')
    if (/^\.\.\.|^\*\s*\w|^\*\*|\.\.\.$/u.test(text) || text === '*' || text === '...') { variadic = true; continue }
    if (/[=?]/u.test(text) && !/^\w+\s*:\s*[^=]*$/u.test(text)) continue
    if (/\?\s*:/u.test(text)) continue
    min++
  }
  const fixed = list.filter(p => !/^\.\.\.|^\*/u.test(p.map(t => t.t).join(' '))).length
  return { min, max: variadic ? VARIADIC : fixed }
}

function collect(tokens: Token[], from: number, to: number, def: OutlineDef, starts: number[], lang: 'js' | 'go' | 'py' | 'c'): void {
  const keywords = lang === 'js' ? JS_KEYWORDS : lang === 'go' ? GO_KEYWORDS : lang === 'py' ? PY_KEYWORDS : C_KEYWORDS
  for (let i = from; i < to; i++) {
    const t = tokens[i]!
    if (t.k === 'id' && ['if', 'for', 'while', 'case', 'catch', 'elif', 'except', 'select'].includes(t.t)) def.cyclo++
    if (t.t === '&&' || t.t === '||' || (lang === 'py' && (t.t === 'and' || t.t === 'or'))) def.cyclo++
    if (t.k !== 'id' || tokens[i + 1]?.t !== '(') continue
    if (keywords.has(t.t) && !(lang === 'js' && t.t === 'super')) continue
    const close = matching(tokens, i + 1)
    const nargs = close <= i + 2 ? 0 : (() => { let d = 0; let n = 1; for (let k = i + 2; k < close; k++) { const x = tokens[k]!.t; if (x === '(' || x === '[' || x === '{') d++; else if (x === ')' || x === ']' || x === '}') d--; else if (x === ',' && d === 0) n++ } return n })()
    const prev = tokens[i - 1]
    const line = lineAt(starts, t.s)
    if (prev?.t === 'new') def.calls.push({ form: 'new', name: t.t, receiver: null, line, nargs })
    else if (prev?.t === '.' || prev?.t === '?.' || prev?.t === '->' || prev?.t === '::') {
      const recv = tokens[i - 2]
      def.calls.push({ form: 'member', name: t.t, receiver: recv?.k === 'id' ? recv.t : null, line, nargs })
    } else if (prev?.t !== 'function' && prev?.t !== 'def' && prev?.t !== 'fn' && prev?.t !== 'func') {
      def.calls.push({ form: 'plain', name: t.t, receiver: null, line, nargs })
    }
  }
}

// ------------------------------------------------------------------ JavaScript and TypeScript

const STATEMENT_START = new Set(['export', 'const', 'let', 'var', 'function', 'class', 'import', 'return', 'if', 'for', 'while', 'switch', 'throw', 'try', 'async', 'interface', 'type', 'enum'])

export function scanJs(file: string, text: string, lang: Lang): OutlineFile {
  const tokens = expandTemplates(significant(lex(text, 'js')), text)
  const starts = lineStarts(text)
  const out: OutlineFile = { file, lang, text, lines: countLines(text), defs: [], classes: [], imports: new Map(), module: modulePath(file), receivers: new Map() }
  // imports
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.t !== 'import') continue
    let j = i + 1
    const names: [string, string][] = []
    let namespace: string | null = null
    if (tokens[j]?.t === 'type') j++
    if (tokens[j]?.k === 'id' && tokens[j]!.t !== 'from') { names.push([tokens[j]!.t, 'default']); j++; if (tokens[j]?.t === ',') j++ }
    if (tokens[j]?.t === '*' && tokens[j + 1]?.t === 'as') { namespace = tokens[j + 2]?.t ?? null; j += 3 }
    if (tokens[j]?.t === '{') {
      const close = matching(tokens, j)
      for (let k = j + 1; k < close; k++) {
        const tk = tokens[k]!
        if (tk.k !== 'id' || tk.t === 'type' || tk.t === 'as') continue
        if (tokens[k + 1]?.t === 'as') { names.push([tokens[k + 2]?.t ?? tk.t, tk.t]); k += 2 } else names.push([tk.t, tk.t])
      }
      j = close + 1
    }
    if (tokens[j]?.t === 'from' && tokens[j + 1]?.k === 'str') {
      const spec = tokens[j + 1]!.t.slice(1, -1)
      const target = spec.startsWith('.') ? modulePath(joinPath(dirname(file), spec)) : spec
      for (const [local, exported] of names) out.imports.set(local, { module: target, name: exported })
      if (namespace !== null) out.imports.set(namespace, { module: target, name: '*' })
    }
  }
  out.specifiers = jsSpecifiers(tokens)
  type Frame ={ kind: 'class' | 'def' | 'block'; name: string | null; def: number | null; close: number }
  const stack: Frame[] = []
  const container = (): string | null => { for (let k = stack.length - 1; k >= 0; k--) { const f = stack[k]!; if (f.kind === 'class') return f.name; if (f.kind === 'def') return null } return null }
  const parentDef = (): number | null => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k]!.def !== null) return stack[k]!.def; return null }
  const directlyInClass = (): boolean => stack.at(-1)?.kind === 'class'
  const startOf = (i: number): number => {
    let k = i
    while (k > 0 && ['export', 'default', 'async', 'static', 'public', 'private', 'protected', 'readonly', 'override', 'abstract', 'declare', 'get', 'set'].includes(tokens[k - 1]!.t)) k--
    return k
  }
  const addDef = (name: string, kind: DefKind, first: number, open: number, close: number, bodyOpen: number, bodyClose: number): number => {
    const a = arity(tokens, open, close)
    const start = tokens[first]!.s
    const end = tokens[bodyClose]!.e
    const def: OutlineDef = {
      name, container: kind === 'function' ? null : container(), kind, start: lineAt(starts, start), end: lineAt(starts, end - 1), startIndex: start, endIndex: end,
      min: a.min, max: a.max, parent: parentDef(), text: text.slice(start, end), signature: text.slice(start, tokens[bodyOpen]!.s).replace(/\s+/gu, ' ').trim().slice(0, 300), cyclo: 1,
      bodyIndex: tokens[bodyOpen]!.s, calls: [],
    }
    out.defs.push(def)
    return out.defs.length - 1
  }
  /** After a parameter list: an optional return type, then the body `{`; or `=>` then a body or expression. */
  const bodyAfter = (close: number, arrow: boolean): { open: number; close: number } | null => {
    let k = close + 1
    if (tokens[k]?.t === ':') { // return type: skip to `{` or `=>` at depth 0
      let depth = 0
      for (k = k + 1; k < tokens.length; k++) {
        const t = tokens[k]!.t
        if (t === '(' || t === '[' || t === '<') depth++
        else if (t === ')' || t === ']' || t === '>') depth--
        else if (t === '{' && depth === 0) { if (tokens[k - 1]?.t === ':' || tokens[k - 1]?.t === '|' || tokens[k - 1]?.t === '&') { k = matching(tokens, k); continue } break }
        else if (t === '=>' && depth === 0) break
        else if ((t === ';' || t === '=') && depth === 0) return null
      }
    }
    if (arrow) {
      if (tokens[k]?.t !== '=>') return null
      k++
    }
    if (tokens[k]?.t === '{') return { open: k, close: matching(tokens, k) }
    if (!arrow) return null
    // expression body: to the end of the statement (a semicolon, a comma, a closing bracket, or a
    // new line that starts a statement, for code written without semicolons)
    let depth = 0
    for (let e = k; e < tokens.length; e++) {
      const t = tokens[e]!.t
      if (e > k && depth === 0 && STATEMENT_START.has(t) && lineAt(starts, tokens[e]!.s) > lineAt(starts, tokens[e - 1]!.s)) return { open: k, close: e - 1 }
      if (t === '(' || t === '[' || t === '{') depth++
      else if (t === ')' || t === ']' || t === '}') { if (depth === 0) return { open: k, close: e - 1 }; depth-- }
      else if ((t === ';' || t === ',') && depth === 0) return { open: k, close: e - 1 }
    }
    return { open: k, close: tokens.length - 1 }
  }
  for (let i = 0; i < tokens.length; i++) {
    while (stack.length > 0 && i > stack.at(-1)!.close) stack.pop()
    const t = tokens[i]!
    if (t.t === 'class' && tokens[i + 1]?.k === 'id') {
      const name = tokens[i + 1]!.t
      let k = i + 2
      const bases: string[] = []
      while (k < tokens.length && tokens[k]!.t !== '{') { if (tokens[k - 1]?.t === 'extends' && tokens[k]!.k === 'id') bases.push(tokens[k]!.t); k++ }
      if (k >= tokens.length) continue
      const close = matching(tokens, k)
      out.classes.push({ name, bases, start: lineAt(starts, t.s), end: lineAt(starts, tokens[close]!.s) })
      stack.push({ kind: 'class', name, def: null, close })
      i = k
      continue
    }
    if (t.t === 'function' && (tokens[i + 1]?.k === 'id' || (tokens[i + 1]?.t === '*' && tokens[i + 2]?.k === 'id'))) {
      const nameAt = tokens[i + 1]?.t === '*' ? i + 2 : i + 1
      let open = nameAt + 1
      if (tokens[open]?.t === '<') open = matching(tokens, open) + 1
      if (tokens[open]?.t !== '(') continue
      const close = matching(tokens, open)
      const body = bodyAfter(close, false)
      if (body === null) continue
      const first = startOf(i)
      const idx = addDef(tokens[nameAt]!.t, 'function', first, open, close, body.open, body.close)
      out.defs[idx]!.container = null
      stack.push({ kind: 'def', name: tokens[nameAt]!.t, def: idx, close: body.close })
      i = body.open
      continue
    }
    if ((t.t === 'const' || t.t === 'let' || t.t === 'var') && tokens[i + 1]?.k === 'id') {
      const name = tokens[i + 1]!.t
      let k = i + 2
      if (tokens[k]?.t === ':') { let depth = 0; for (k = k + 1; k < tokens.length; k++) { const x = tokens[k]!.t; if (x === '<' || x === '(' || x === '[' || x === '{') depth++; else if (x === '>' || x === ')' || x === ']' || x === '}') depth--; else if (x === '=' && depth === 0) break } }
      if (tokens[k]?.t !== '=') continue
      k++
      if (tokens[k]?.t === 'async') k++
      if (tokens[k]?.t === 'function') { k++; if (tokens[k]?.k === 'id') k++ }
      let open = k
      if (tokens[open]?.t === '<') open = matching(tokens, open) + 1
      let close: number
      if (tokens[open]?.t === '(') close = matching(tokens, open)
      else if (tokens[open]?.k === 'id' && tokens[open + 1]?.t === '=>') { close = open; open = open - 1 }
      else continue
      const isArrow = tokens[open + 1]?.t !== undefined && (tokens[close + 1]?.t === '=>' || tokens[close + 1]?.t === ':' || tokens[k - 1]?.t !== 'function')
      const body = tokens[close + 1]?.t === '{' ? { open: close + 1, close: matching(tokens, close + 1) } : bodyAfter(close, isArrow)
      if (body === null) continue
      const first = startOf(i)
      const a = open === close ? { min: 1, max: 1 } : null
      const idx = addDef(name, 'function', first, open, close, body.open, body.close)
      if (a !== null) { out.defs[idx]!.min = 1; out.defs[idx]!.max = 1 }
      out.defs[idx]!.container = null
      stack.push({ kind: 'def', name, def: idx, close: body.close })
      i = body.open
      continue
    }
    if (directlyInClass() && t.k === 'id' && !['if', 'for', 'while', 'return'].includes(t.t)) {
      // method: name ( ... ) [: T] { ... }   or property arrow: name = (...) => ...
      let k = i + 1
      if (tokens[k]?.t === '?' || tokens[k]?.t === '!') k++
      if (tokens[k]?.t === '<') k = matching(tokens, k) + 1
      if (tokens[k]?.t === '(') {
        const close = matching(tokens, k)
        const body = bodyAfter(close, false)
        if (body === null) continue
        const kind: DefKind = t.t === 'constructor' ? 'constructor' : 'method'
        const idx = addDef(t.t, kind, startOf(i), k, close, body.open, body.close)
        stack.push({ kind: 'def', name: t.t, def: idx, close: body.close })
        i = body.open
        continue
      }
      if (tokens[k]?.t === '=' || tokens[k]?.t === ':') {
        let e = k
        if (tokens[e]?.t === ':') { let depth = 0; for (e = e + 1; e < tokens.length; e++) { const x = tokens[e]!.t; if (x === '<' || x === '(' || x === '[') depth++; else if (x === '>' || x === ')' || x === ']') depth--; else if ((x === '=' || x === ';') && depth === 0) break } }
        if (tokens[e]?.t !== '=') continue
        let open = e + 1
        if (tokens[open]?.t === 'async') open++
        if (tokens[open]?.t !== '(') continue
        const close = matching(tokens, open)
        const body = bodyAfter(close, true)
        if (body === null) continue
        const idx = addDef(t.t, 'method', startOf(i), open, close, body.open, body.close)
        stack.push({ kind: 'def', name: t.t, def: idx, close: body.close })
        i = body.open
        continue
      }
    }
    if (t.t === '{') stack.push({ kind: 'block', name: null, def: null, close: matching(tokens, i) })
  }
  // calls: each token range belongs to its innermost definition
  attributeCalls(out, tokens, starts, 'js')
  return out
}

function attributeCalls(out: OutlineFile, tokens: Token[], starts: number[], lang: 'js' | 'go' | 'py' | 'c'): void {
  const order = out.defs.map((d, i) => i).sort((a, b) => out.defs[a]!.startIndex - out.defs[b]!.startIndex)
  for (const index of order) {
    const def = out.defs[index]!
    const inner = out.defs.filter((d, j) => j !== index && d.startIndex > def.startIndex && d.endIndex <= def.endIndex)
    const from = tokens.findIndex(t => t.s >= def.bodyIndex)
    if (from < 0) continue
    let i = from
    while (i < tokens.length && tokens[i]!.s < def.endIndex) {
      const nested = inner.find(d => tokens[i]!.s >= d.startIndex && tokens[i]!.s < d.endIndex)
      if (nested !== undefined) { while (i < tokens.length && tokens[i]!.s < nested.endIndex) i++; continue }
      const runEnd = (() => { let k = i; while (k < tokens.length && tokens[k]!.s < def.endIndex && !inner.some(d => tokens[k]!.s >= d.startIndex && tokens[k]!.s < d.endIndex)) k++; return k })()
      collect(tokens, i, runEnd, def, starts, lang)
      i = runEnd
    }
  }
}

/** Fill the calls of an outline built elsewhere (ctags tier): lexical calls inside each body. */
export function outlineCalls(out: OutlineFile): void {
  const profile = out.lang === 'python' ? 'python' : out.lang === 'go' ? 'go' : out.lang === 'rust' ? 'rust' : out.lang === 'javascript' || out.lang === 'typescript' ? 'js' : 'c'
  const tokens = significant(lex(out.text, profile)).filter(t => t.k !== 'pp')
  attributeCalls(out, tokens, lineStarts(out.text), profile === 'python' ? 'py' : profile === 'go' ? 'go' : profile === 'js' ? 'js' : 'c')
}

function modulePath(file: string): string {
  const p = posix(file).replace(/\.(?:d\.)?[cm]?[jt]sx?$/u, '').replace(/\.py$/u, '')
  return p.endsWith('/index') ? p.slice(0, -6) : p.endsWith('/__init__') ? p.slice(0, -9) : p
}

// ------------------------------------------------------------------ Python

export function scanPython(file: string, text: string): OutlineFile {
  const tokens = lex(text, 'python')
  const starts = lineStarts(text)
  const sig = tokens.filter(t => t.k !== 'com')
  const out: OutlineFile = { file, lang: 'python', text, lines: countLines(text), defs: [], classes: [], imports: new Map(), module: modulePath(file).replace(/\//gu, '.'), receivers: new Map() }
  const lines = text.split('\n')
  const indentOf = (line: number): number => (/^[ \t]*/u.exec(lines[line - 1] ?? '')?.[0] ?? '').replace(/\t/gu, '    ').length
  // lines that start inside a multi-line string do not count for blocks
  const insideString = new Set<number>()
  for (const t of tokens) if (t.k === 'str') { const a = lineAt(starts, t.s); const b = lineAt(starts, t.e - 1); for (let l = a + 1; l <= b; l++) insideString.add(l) }
  const blockEnd = (line: number, indent: number): number => {
    let last = line
    for (let l = line + 1; l <= lines.length; l++) {
      if (insideString.has(l)) { last = l; continue }
      const raw = lines[l - 1] ?? ''
      if (raw.trim().length === 0 || raw.trim().startsWith('#')) continue
      if (indentOf(l) <= indent) break
      last = l
    }
    return last
  }
  // imports
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i]!
    if (t.t === 'from' && sig[i + 1] !== undefined) {
      let k = i + 1
      let mod = ''
      while (k < sig.length && sig[k]!.t !== 'import') { mod += sig[k]!.t; k++ }
      k++
      while (k < sig.length && lineAt(starts, sig[k]!.s) === lineAt(starts, t.s) || (sig[k]?.t === '(' || sig[k - 1]?.t === '(' || sig[k - 1]?.t === ',')) {
        const tk = sig[k]
        if (tk === undefined) break
        if (tk.k === 'id' && tk.t !== 'as') {
          if (sig[k + 1]?.t === 'as') { out.imports.set(sig[k + 2]?.t ?? tk.t, { module: mod, name: tk.t }); k += 3; continue }
          out.imports.set(tk.t, { module: mod, name: tk.t })
        }
        if (tk.t === ')') break
        k++
      }
    } else if (t.t === 'import' && sig[i - 1]?.t !== undefined && lineAt(starts, sig[i - 1]!.s) !== lineAt(starts, t.s) || (t.t === 'import' && i === 0)) {
      let k = i + 1
      let mod = ''
      while (k < sig.length && lineAt(starts, sig[k]!.s) === lineAt(starts, t.s) && sig[k]!.t !== 'as' && sig[k]!.t !== ',') { mod += sig[k]!.t; k++ }
      const alias = sig[k]?.t === 'as' ? sig[k + 1]?.t : mod.split('.').at(-1)
      if (alias !== undefined && mod.length > 0) out.imports.set(alias, { module: mod, name: '*' })
    }
  }
  const classStack: { name: string; indent: number; end: number }[] = []
  for (let i = 0; i < sig.length; i++) {
    const t = sig[i]!
    const line = lineAt(starts, t.s)
    if (lineAt(starts, sig[i - 1]?.s ?? -1) === line && i > 0 && !(sig[i - 1]!.t === 'async')) continue // only line-leading keywords
    while (classStack.length > 0 && line > classStack.at(-1)!.end) classStack.pop()
    if (t.t === 'class' && sig[i + 1]?.k === 'id') {
      const indent = indentOf(line)
      const end = blockEnd(line, indent)
      const bases: string[] = []
      if (sig[i + 2]?.t === '(') { const close = matching(sig, i + 2); for (let k = i + 3; k < close; k++) if (sig[k]!.k === 'id') bases.push(sig[k]!.t) }
      out.classes.push({ name: sig[i + 1]!.t, bases, start: line, end })
      classStack.push({ name: sig[i + 1]!.t, indent, end })
      continue
    }
    const isDef = t.t === 'def' || (t.t === 'async' && sig[i + 1]?.t === 'def')
    if (!isDef) continue
    const at = t.t === 'async' ? i + 1 : i
    const nameTok = sig[at + 1]
    if (nameTok?.k !== 'id' || sig[at + 2]?.t !== '(') continue
    const close = matching(sig, at + 2)
    const indent = indentOf(line)
    const end = blockEnd(line, indent)
    // the innermost enclosing definition and class: a def directly in a class body is a method
    const parentIndex = [...out.defs.keys()].reverse().find(k => { const d = out.defs[k]!; return d.start < line && d.end >= end && indentOf(d.start) < indent })
    const parent = parentIndex ?? null
    const cls = classStack.at(-1)
    const inClass = cls !== undefined && indent > cls.indent && (parent === null || indentOf(out.defs[parent]!.start) < cls.indent)
    const a = arity(sig, at + 2, close, inClass)
    const colon = sig.findIndex((x, k) => k > close && x.t === ':')
    const startIndex = starts[line - 1]! + indent
    const endIndex = Math.min(text.length, (starts[end] ?? text.length + 1) - 1)
    out.defs.push({
      name: nameTok.t, container: inClass ? cls!.name : null,
      kind: inClass ? (nameTok.t === '__init__' ? 'constructor' : 'method') : 'function', start: line, end, startIndex, endIndex,
      min: a.min, max: a.max, parent, text: text.slice(startIndex, endIndex), signature: (lines[line - 1] ?? '').trim().slice(0, 300), cyclo: 1,
      bodyIndex: colon >= 0 ? sig[colon]!.e : startIndex, calls: [],
    })
  }
  attributeCalls(out, sig, starts, 'py')
  return out
}

// ------------------------------------------------------------------ Go

export function scanGo(file: string, text: string): OutlineFile {
  const tokens = significant(lex(text, 'go'))
  const starts = lineStarts(text)
  const pkgAt = tokens.findIndex(t => t.t === 'package')
  const pkg = pkgAt >= 0 ? tokens[pkgAt + 1]?.t ?? '' : basename(dirname(file))
  const out: OutlineFile = { file, lang: 'go', text, lines: countLines(text), defs: [], classes: [], imports: new Map(), module: pkg, receivers: new Map() }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.t === 'import') {
      const one = (k: number): void => {
        const alias = tokens[k]?.k === 'id' ? tokens[k]!.t : null
        const str = tokens[alias !== null ? k + 1 : k]
        if (str?.k === 'str') { const path = str.t.slice(1, -1); out.imports.set(alias ?? path.split('/').at(-1)!, { module: path.split('/').at(-1)!, name: '*' }) }
      }
      if (tokens[i + 1]?.t === '(') { const close = matching(tokens, i + 1); for (let k = i + 2; k < close; k++) if (tokens[k]!.k === 'str' || (tokens[k]!.k === 'id' && tokens[k + 1]?.k === 'str')) { one(k); if (tokens[k]!.k === 'id') k++ } } else one(i + 1)
      continue
    }
    if (t.t === 'type' && tokens[i + 1]?.k === 'id' && (tokens[i + 2]?.t === 'struct' || tokens[i + 2]?.t === 'interface')) {
      const open = tokens.findIndex((x, k) => k > i && x.t === '{')
      const close = open < 0 ? i : matching(tokens, open)
      out.classes.push({ name: tokens[i + 1]!.t, bases: [], start: lineAt(starts, t.s), end: lineAt(starts, tokens[close]!.s) })
      continue
    }
    if (t.t !== 'func') continue
    let k = i + 1
    let container: string | null = null
    let receiver: string | null = null
    if (tokens[k]?.t === '(') { // method receiver
      const close = matching(tokens, k)
      const ids = tokens.slice(k + 1, close).filter(x => x.k === 'id')
      receiver = ids.length > 1 ? ids[0]!.t : null
      container = ids.at(-1)?.t ?? null
      k = close + 1
    }
    if (tokens[k]?.k !== 'id') continue
    const name = tokens[k]!.t
    let open = k + 1
    if (tokens[open]?.t === '[') open = matching(tokens, open) + 1
    if (tokens[open]?.t !== '(') continue
    const close = matching(tokens, open)
    // result types, then the body
    let b = close + 1
    let depth = 0
    for (; b < tokens.length; b++) {
      const x = tokens[b]!.t
      if (x === '(' || x === '[') depth++
      else if (x === ')' || x === ']') depth--
      else if (x === '{' && depth === 0) { if (tokens[b - 1]?.t === 'struct' || tokens[b - 1]?.t === 'interface') { b = matching(tokens, b); continue } break }
      else if (x === 'func' && depth === 0) break
    }
    if (tokens[b]?.t !== '{') continue
    const bodyClose = matching(tokens, b)
    const a = arity(tokens, open, close)
    const startIndex = t.s
    const endIndex = tokens[bodyClose]!.e
    out.defs.push({
      name, container, kind: container === null ? 'function' : 'method', start: lineAt(starts, startIndex), end: lineAt(starts, endIndex - 1), startIndex, endIndex,
      min: a.min, max: a.max, parent: null, text: text.slice(startIndex, endIndex), signature: text.slice(startIndex, tokens[b]!.s).replace(/\s+/gu, ' ').trim().slice(0, 300), cyclo: 1,
      bodyIndex: tokens[b]!.s, calls: [],
    })
    if (receiver !== null) out.receivers.set(out.defs.length - 1, receiver)
    i = b
  }
  attributeCalls(out, tokens, starts, 'go')
  return out
}

// ------------------------------------------------------------------ generic resolution (JS, TS, Python, Go)

export interface OutlineResult { definitions: Definition[]; edges: CallEdge[]; types: TypeDef[]; overApproximate: number }

export function resolveOutline(files: readonly OutlineFile[]): OutlineResult {
  type Rec = { def: OutlineDef; file: OutlineFile; id: string; index: number }
  const recs: Rec[] = []
  const ids = new Set<string>()
  for (const file of files) file.defs.forEach((def, index) => {
    let id = `${file.file}#${def.start}:${def.name}`
    for (let n = 2; ids.has(id); n++) id = `${file.file}#${def.start}:${def.name}~${n}`
    ids.add(id)
    recs.push({ def, file, id, index })
  })
  const byModule = new Map<string, OutlineFile[]>()
  for (const file of files) pushTo(byModule, file.module, file)
  const classes = new Map<string, string[]>() // class -> bases
  for (const file of files) for (const cls of file.classes) classes.set(cls.name, cls.bases)
  const methodsOf = (cls: string, name: string): Rec[] => {
    const seen = new Set<string>()
    const queue = [cls]
    while (queue.length > 0) {
      const c = queue.shift()!
      if (seen.has(c)) continue
      seen.add(c)
      const own = recs.filter(r => r.def.container === c && r.def.name === name)
      if (own.length > 0) return own
      queue.push(...(classes.get(c) ?? []))
    }
    return []
  }
  const ok = (r: Rec, n: number): boolean => n >= r.def.min && n <= r.def.max
  const inModule = (module: string, name: string): Rec[] => {
    const targets = [...(byModule.get(module) ?? []), ...files.filter(f => f.module.endsWith(`/${module}`) || f.module.endsWith(`.${module}`) || stem(f.file) === module.split(/[./]/u).at(-1))]
    return recs.filter(r => targets.includes(r.file) && r.def.container === null && r.def.name === name)
  }
  const edges: CallEdge[] = []
  const seen = new Set<string>()
  let overApproximate = 0
  for (const rec of recs) {
    for (const call of rec.def.calls) {
      let list: Rec[] = []
      if (call.form === 'new') list = recs.filter(r => r.def.container === call.name && r.def.kind === 'constructor')
      else if (call.form === 'member') {
        const recv = call.receiver
        const selfLike = recv === 'this' || recv === 'self' || (rec.file.lang === 'go' && recv !== null && rec.file.receivers.get(rec.index) === recv)
        const imported = recv === null ? undefined : rec.file.imports.get(recv)
        if (selfLike && rec.def.container !== null) list = methodsOf(rec.def.container, call.name)
        else if (selfLike && recv === 'super') list = []
        else if (imported !== undefined && imported.name === '*') list = inModule(imported.module, call.name)
        else if (recv !== null && classes.has(recv)) list = methodsOf(recv, call.name)
        else if (recv !== null && rec.file.lang === 'go' && !classes.has(recv) && /^[a-z]/u.test(recv) && rec.def.calls.every(() => true) && files.some(f => f.module === recv)) list = inModule(recv, call.name)
        else list = recs.filter(r => r.def.container !== null && r.def.name === call.name)
      } else {
        const sameFile = rec.file.defs
          .map((d, i) => ({ d, i }))
          .filter(({ d }) => d.container === null && d.name === call.name && (d.parent === null || d.parent === rec.def.parent || d.parent === rec.index))
          .map(({ i }) => recs.find(r => r.file === rec.file && r.index === i)!)
        const imported = rec.file.imports.get(call.name)
        if (sameFile.length > 0) list = sameFile
        else if (imported !== undefined) list = inModule(imported.module, imported.name === 'default' ? call.name : imported.name)
        else if (classes.has(call.name) && rec.file.lang === 'python') list = recs.filter(r => r.def.container === call.name && r.def.kind === 'constructor')
        else if (rec.file.lang === 'go') list = recs.filter(r => r.file.module === rec.file.module && r.def.container === null && r.def.name === call.name)
        else list = recs.filter(r => r.def.container === null && r.def.name === call.name && r.def.parent === null)
      }
      const targets = list.filter(r => ok(r, call.form === 'new' || call.form === 'plain' && rec.file.lang === 'python' && classes.has(call.name) ? call.nargs : call.nargs))
      if (targets.length > 1) overApproximate++
      for (const target of targets) {
        const key = `${rec.id}\u0000${target.id}`
        if (seen.has(key)) continue
        seen.add(key)
        edges.push({ from: rec.id, to: target.id, line: call.line, candidates: targets.length })
      }
    }
  }
  const definitions = recs.map((rec): Definition => ({
    id: rec.id, lang: rec.file.lang, name: rec.def.name, qualified: [rec.file.module, rec.def.container, rec.def.name].filter(Boolean).join('.'), container: rec.def.container,
    kind: rec.def.kind, file: rec.file.file, start: rec.def.start, end: rec.def.end, startIndex: rec.def.startIndex, endIndex: rec.def.endIndex,
    arity: [rec.def.min, rec.def.max], signature: rec.def.signature, returnType: null, template: false, macroDefined: null, macroHeavy: false,
    parent: rec.def.parent === null ? null : recs.find(r => r.file === rec.file && r.index === rec.def.parent)?.id ?? null,
    test: isTestPath(rec.file.file), metrics: { loc: codeLines(rec.def.text), cyclo: rec.def.cyclo, macros: 0, unsafe: [] }, hash: sha256(rec.def.text),
  }))
  const types: TypeDef[] = []
  for (const file of files) for (const cls of file.classes) types.push({ name: cls.name, qualified: `${file.module}.${cls.name}`, kind: 'class', file: file.file, start: cls.start, end: cls.end })
  return { definitions, edges, types, overApproximate }
}

// ------------------------------------------------------------------ C, C++ and Rust fallback (no grammar)

/** A brace-based outline of a C or C++ file, as raw facts for the C-family resolver (all calls untyped). */
export function scanCFamilyOutline(file: string, source: string, lang: Lang): FileFacts {
  const raw = lex(source, 'c')
  const starts = lineStarts(source)
  const text = elideEmptyMacros(source, raw)
  const tokens = significant(lex(text, 'c')).filter(t => t.k !== 'pp')
  const facts = emptyFacts(file, lang, source, countLines(source))
  facts.macros = macrosOf(raw, starts)
  for (const t of raw) if (t.k === 'pp') { const m = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/u.exec(t.t); if (m !== null) facts.includes.push(m[1]!) }
  type Frame = { kind: 'ns' | 'class' | 'block'; name: string; close: number }
  const stack: Frame[] = []
  const scope = (): string[] => stack.filter(f => f.kind !== 'block').map(f => f.name)
  const cls = (): string | null => { const top = stack.at(-1); return top?.kind === 'class' ? top.name : null }
  for (let i = 0; i < tokens.length; i++) {
    while (stack.length > 0 && i > stack.at(-1)!.close) stack.pop()
    if (tokens[i]!.t !== '{') continue
    const close = matching(tokens, i)
    if (stack.some(f => f.kind === 'block')) continue
    // namespace or class head?
    let k = i - 1
    const head: Token[] = []
    while (k >= 0 && ![';', '{', '}'].includes(tokens[k]!.t)) { head.unshift(tokens[k]!); k-- }
    const words = head.map(t => t.t)
    const nsAt = words.lastIndexOf('namespace')
    if (nsAt >= 0) { stack.push({ kind: 'ns', name: words[nsAt + 1] ?? '(anonymous)', close }); continue }
    const classAt = classKeyAt(words)
    if (classAt >= 0 && !words.includes('(') && !words.includes('=') && words[classAt - 1] !== 'enum') {
      const nameTok = head[classAt + 1]
      const name = nameTok !== undefined && nameTok.k === 'id' && !C_KEYWORDS.has(nameTok.t) ? nameTok.t : '(anonymous)'
      // the class fact, so the resolver keeps the methods inside it as members (`S.get`, not `.get`)
      if (name !== '(anonymous)') {
        facts.classes.push({
          name, scope: scope(), kind: words[classAt]!, bases: outlineBases(head, classAt + 2), fields: new Map(), typedefs: new Map(),
          templateParams: [], start: lineAt(starts, head[0]!.s), end: lineAt(starts, tokens[close]!.e - 1), parent: null,
        })
      }
      stack.push({ kind: 'class', name, close })
      continue
    }
    if (words[0] === 'extern' && head[1]?.k === 'str') { stack.push({ kind: 'ns', name: '', close }); stack.pop(); continue }
    // a function body: `name ( ... ) [qualifiers] [: initializers] {`
    let p = head.length - 1
    while (p >= 0 && head[p]!.t !== ')') p--
    // skip member initializers `: a(b), c(d)` back to the parameter list
    const colon = (() => { let d = 0; for (let q = head.length - 1; q >= 0; q--) { const x = head[q]!.t; if (x === ')') d++; else if (x === '(') d--; else if (x === ':' && d === 0 && head[q - 1]?.t === ')') return q - 1; } return -1 })()
    if (colon >= 0) p = colon
    if (p < 0) { stack.push({ kind: 'block', name: '', close }); continue }
    let depth = 0
    let open = p
    for (; open >= 0; open--) { const x = head[open]!.t; if (x === ')') depth++; else if (x === '(') { depth--; if (depth === 0) break } }
    const nameTok = head[open - 1]
    if (open <= 0 || nameTok === undefined || nameTok.k !== 'id' || C_KEYWORDS.has(nameTok.t)) { stack.push({ kind: 'block', name: '', close }); continue }
    const qualifier: string[] = []
    let q = open - 2
    let name = nameTok.t
    if (head[open - 2]?.t === '~') { name = `~${name}`; q = open - 3 }
    if (head[open - 2]?.t === 'operator' || head[open - 3]?.t === 'operator') name = `operator${head[open - 2]?.t === 'operator' ? nameTok.t : head[open - 2]!.t}`
    while (head[q]?.t === '::' && head[q - 1]?.k === 'id') { qualifier.unshift(head[q - 1]!.t); q -= 2 }
    const first = head[0]!
    let startTok = first
    if (words[0] === 'template') startTok = first
    const startIndex = startTok.s
    const endIndex = tokens[close]!.e
    const container = cls() ?? qualifier.at(-1) ?? null
    const def: RawDef = {
      name, scope: scope(), qualifier, container, kind: name.startsWith('~') ? 'destructor' : container !== null && name === container ? 'constructor' : container !== null ? 'method' : 'function',
      start: lineAt(starts, startIndex), end: lineAt(starts, endIndex - 1), startIndex, endIndex, params: [], returnType: null, template: words.includes('template'), templateParams: [], requires: [],
      macroDefined: null, parent: null, locals: new Map(), calls: [], macroCalls: [], cyclo: 1, unsafe: [],
      signature: source.slice(startIndex, tokens[i]!.s).replace(/\s+/gu, ' ').trim().slice(0, 300), text: source.slice(startIndex, endIndex),
    }
    const a = arity(head, open, p)
    def.params = Array.from({ length: a.max === VARIADIC ? a.min : a.max }, (_, n) => ({ name: null, type: '', hasDefault: n >= a.min, variadic: false }))
    if (a.max === VARIADIC) def.params.push({ name: null, type: '...', hasDefault: false, variadic: true })
    const outline: OutlineDef = { ...def, min: a.min, max: a.max, parent: null, bodyIndex: tokens[i]!.s, calls: [] }
    collect(tokens, i + 1, close, outline, starts, 'c')
    def.cyclo = outline.cyclo
    def.calls = outline.calls.map((c): RawCall => ({
      form: c.form === 'member' ? 'member' : 'plain', name: c.name, qualifier: [], receiver: c.form === 'member' ? { k: 'unknown' } : null, arrow: false,
      args: Array.from({ length: c.nargs }, () => ({ k: 'unknown' }) as Expr), line: c.line, templateArgs: [], lexical: true,
    }))
    facts.defs.push(def)
    stack.push({ kind: 'block', name, close })
  }
  return facts
}

/** Base names of a class head (`: public A, private ns::B<T>` -> A, B), read lexically. */
function outlineBases(head: readonly Token[], from: number): string[] {
  let k = from
  while (k < head.length && head[k]!.t !== ':') k++
  const bases: string[] = []
  let angle = 0
  let last: string | null = null
  for (k++; k <= head.length; k++) {
    const x = head[k]
    if (x === undefined || (x.t === ',' && angle === 0)) { if (last !== null) bases.push(last); last = null; if (x === undefined) break; continue }
    if (x.t === '<') angle++
    else if (x.t === '>') angle--
    else if (x.t === '>>') angle -= 2
    else if (angle === 0 && x.k === 'id' && !BASE_WORDS.has(x.t)) last = x.t
  }
  return bases
}
const BASE_WORDS = new Set(['public', 'private', 'protected', 'virtual'])

/** The class key of a head outside template brackets (`template <class T> struct S` -> `struct`). */
function classKeyAt(words: readonly string[]): number {
  let angle = 0
  for (let k = 0; k < words.length; k++) {
    const w = words[k]!
    if (w === '<') angle++
    else if (w === '>') angle--
    else if (w === '>>') angle -= 2
    else if (angle <= 0 && (w === 'class' || w === 'struct' || w === 'union')) return k
  }
  return -1
}

/** A brace-based outline of a Rust file, as facts for the Rust resolver. */
export function scanRustOutline(file: string, text: string): RustFacts {
  const tokens = significant(lex(text, 'rust'))
  const starts = lineStarts(text)
  const facts: RustFacts = { file, text, lines: countLines(text), module: rustModuleOf(file), defs: [], decls: [], types: [], impls: [], uses: new Map(), mods: [], macros: new Map(), includes: [], parseErrors: 0 }
  type Frame = { kind: 'impl' | 'mod' | 'block' | 'fn'; name: string | null; close: number; def: number | null }
  const stack: Frame[] = []
  for (let i = 0; i < tokens.length; i++) {
    while (stack.length > 0 && i > stack.at(-1)!.close) stack.pop()
    const t = tokens[i]!
    if (t.t === 'impl' || t.t === 'trait') {
      const open = tokens.findIndex((x, k) => k > i && (x.t === '{' || x.t === ';'))
      if (open < 0 || tokens[open]!.t !== '{') continue
      const ids = tokens.slice(i + 1, open).filter(x => x.k === 'id' && x.t !== 'for' && x.t !== 'where' && x.t !== 'dyn')
      const forAt = tokens.slice(i + 1, open).findIndex(x => x.t === 'for')
      const type = t.t === 'trait' ? ids[0]?.t ?? null : forAt >= 0 ? tokens.slice(i + 1 + forAt + 1, open).find(x => x.k === 'id')?.t ?? null : ids.find(x => /^[A-Z]/u.test(x.t))?.t ?? ids[0]?.t ?? null
      if (t.t === 'trait' && type !== null) facts.types.push({ name: type, module: facts.module, kind: 'trait', fields: new Map(), start: lineAt(starts, t.s), end: lineAt(starts, t.s) })
      if (t.t === 'impl' && type !== null) facts.impls.push({ type, trait: forAt >= 0 ? ids[0]?.t ?? null : null })
      stack.push({ kind: 'impl', name: type, close: matching(tokens, open), def: null })
      i = open
      continue
    }
    if (t.t === 'struct' || t.t === 'enum') { const name = tokens[i + 1]?.t; if (name !== undefined) facts.types.push({ name, module: facts.module, kind: t.t, fields: new Map(), start: lineAt(starts, t.s), end: lineAt(starts, t.s) }); continue }
    if (t.t !== 'fn' || tokens[i + 1]?.k !== 'id') continue
    let open = i + 2
    if (tokens[open]?.t === '<') open = matching(tokens, open) + 1
    if (tokens[open]?.t !== '(') continue
    const close = matching(tokens, open)
    let b = close + 1
    while (b < tokens.length && tokens[b]!.t !== '{' && tokens[b]!.t !== ';') b++
    if (tokens[b]?.t !== '{') continue
    const bodyClose = matching(tokens, b)
    let first = i
    while (first > 0 && ['pub', 'async', 'unsafe', 'const', 'extern', ')'].includes(tokens[first - 1]!.t)) {
      if (tokens[first - 1]!.t === ')') { let d = 0; let k = first - 1; for (; k >= 0; k--) { if (tokens[k]!.t === ')') d++; else if (tokens[k]!.t === '(') { d--; if (d === 0) break } } if (tokens[k - 1]?.t !== 'pub') break; first = k - 1; continue }
      first--
    }
    const impl = [...stack].reverse().find(f => f.kind === 'impl' || f.kind === 'fn')
    const container = impl?.kind === 'impl' ? impl.name : null
    const hasSelf = /^&?\s*(?:'\w+\s+)?(?:mut\s+)?self\b/u.test(text.slice(tokens[open]!.e, tokens[close]!.s).trim())
    const a = arity(tokens, open, close, true)
    const startIndex = tokens[first]!.s
    const endIndex = tokens[bodyClose]!.e
    const parent = impl?.kind === 'fn' ? impl.def : null
    const outline: OutlineDef = { name: tokens[i + 1]!.t, container, kind: container === null ? 'function' : 'method', start: 0, end: 0, startIndex, endIndex, min: a.min, max: a.max, parent, text: '', signature: '', cyclo: 1, bodyIndex: tokens[b]!.s, calls: [] }
    collect(tokens, b + 1, bodyClose, outline, starts, 'c')
    facts.defs.push({
      name: outline.name, module: facts.module, container, trait: null, hasSelf, kind: outline.kind, start: lineAt(starts, startIndex), end: lineAt(starts, endIndex - 1),
      startIndex, endIndex, params: Array.from({ length: a.max === VARIADIC ? a.min : a.max }, () => ({ name: null, type: '', hasDefault: false, variadic: false })),
      returnType: null, generic: tokens[i + 2]?.t === '<', parent, locals: new Map(), macroCalls: [], cyclo: outline.cyclo, unsafe: [],
      calls: outline.calls.map((c): RawCall => ({ form: c.form === 'member' ? 'member' : 'plain', name: c.name, qualifier: [], receiver: c.form === 'member' ? (c.receiver === 'self' ? { k: 'this' } : { k: 'unknown' }) : null, arrow: false, args: Array.from({ length: c.nargs }, () => ({ k: 'unknown' }) as Expr), line: c.line, templateArgs: [], lexical: true })),
      signature: text.slice(startIndex, tokens[b]!.s).replace(/\s+/gu, ' ').trim().slice(0, 300), text: text.slice(startIndex, endIndex),
    })
    stack.push({ kind: 'fn', name: outline.name, close: bodyClose, def: facts.defs.length - 1 })
    i = b
  }
  return facts
}
