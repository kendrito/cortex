/**
 * Rust extraction and resolution (tier 2). Definitions are `fn` items with a body: free functions,
 * methods and associated functions in `impl` blocks, trait default methods and nested `fn` items.
 * Calls are call expressions, method calls and, because macro arguments are an opaque token tree
 * to the parser, calls found lexically inside macro invocations (`assert_eq!(area(&p), 1.0)`).
 * Resolution follows Rust's own rules where the text allows: `self` and typed bindings give the
 * receiver type, `Type::f` and `Self::f` name the impl, `use` imports name the module, a trait
 * method reaches the impls of that trait. Rust has no overloading, so arity and names rarely
 * leave more than one candidate.
 */

import { isTestPath } from '../lang.js'
import type { CallEdge, Definition, DefKind, External, TypeDef } from '../types.js'
import { codeLines, countLines, dirname, pushTo, sha256, stem } from '../util.js'
import type { Expr, LocalType, RawCall, RawParam } from './facts.js'
import { lex } from './lexer.js'
import type { TsNode, TsParser } from './treesitter.js'
import { errorCount } from './treesitter.js'

const VARIADIC = 255
const STD_ROOTS = new Set(['std', 'core', 'alloc', 'Vec', 'String', 'Option', 'Result', 'Box', 'Rc', 'Arc', 'HashMap', 'HashSet', 'BTreeMap', 'BTreeSet', 'VecDeque', 'Some', 'None', 'Ok', 'Err', 'Default', 'From', 'Into', 'Iterator', 'f64', 'f32', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'usize', 'isize', 'i8', 'i16', 'char', 'str', 'bool', 'Cell', 'RefCell', 'Mutex', 'fmt', 'io', 'mem', 'ptr', 'cmp', 'ops'])
const CONTROL_MACROS = new Set(['assert', 'assert_eq', 'assert_ne', 'debug_assert', 'debug_assert_eq', 'debug_assert_ne', 'panic', 'unreachable', 'todo', 'unimplemented', 'try', 'matches', 'bail', 'ensure'])
/** A `macro_rules!` body that expands to control flow makes its callers macro-heavy. */
const RUST_CONTROL = /=>[\s\S]*(?:\b(?:if|match|loop|while|for|return|break|continue)\b|\b(?:panic|unreachable|assert|assert_eq|assert_ne)!)/u

interface RustDef {
  name: string; module: string[]; container: string | null; trait: string | null; hasSelf: boolean
  kind: DefKind; start: number; end: number; startIndex: number; endIndex: number
  params: RawParam[]; returnType: string | null; generic: boolean; parent: number | null
  locals: Map<string, LocalType>; calls: RawCall[]; macroCalls: string[]; cyclo: number; unsafe: string[]
  signature: string; text: string
}
interface RustType { name: string; module: string[]; kind: string; fields: Map<string, string>; start: number; end: number }
interface RustImpl { type: string; trait: string | null }
export interface RustFacts {
  file: string; text: string; lines: number; module: string[]
  defs: RustDef[]; decls: { name: string; container: string | null; line: number }[]
  types: RustType[]; impls: RustImpl[]; uses: Map<string, string[]>; mods: string[][]; macros: Map<string, string>
  includes: string[]; parseErrors: number
}

function named(node: TsNode | null): TsNode[] {
  const out: TsNode[] = []
  if (node === null) return out
  for (const child of node.namedChildren) if (child !== null && child !== undefined && child.type !== 'line_comment' && child.type !== 'block_comment') out.push(child)
  return out
}
const field = (node: TsNode | null, name: string): TsNode | null => (node === null ? null : node.childForFieldName(name))
const collapse = (text: string): string => { const flat = text.replace(/\s+/gu, ' ').trim(); return flat.length <= 300 ? flat : `${flat.slice(0, 299)}…` }

/** The simple type name of a type text: `&mut geo::Point<T>` -> `Point`. */
export function rustTypeName(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null
  let t = text.trim().replace(/^&\s*(?:'\w+\s+)?(?:mut\s+)?/u, '').replace(/^(?:dyn|impl)\s+/u, '').replace(/^\*(?:const|mut)\s+/u, '')
  const generic = t.indexOf('<')
  if (generic >= 0) t = t.slice(0, generic)
  const name = t.split('::').at(-1)?.trim() ?? ''
  return /^[A-Za-z_]\w*$/u.test(name) ? name : null
}

/** The module path of a file: `src/geo/mod.rs` -> ['geo'], `src/lib.rs` -> []. */
export function rustModuleOf(file: string): string[] {
  const parts = file.split('/')
  const src = parts.lastIndexOf('src')
  const rel = src >= 0 ? parts.slice(src + 1) : parts.slice(-1)
  const last = rel.at(-1) ?? ''
  const dirs = rel.slice(0, -1)
  const base = stem(last)
  if (base === 'lib' || base === 'main' || base === 'mod') return dirs
  return [...dirs, base]
}

export function extractRust(parser: TsParser, file: string, text: string): RustFacts {
  const facts: RustFacts = {
    file, text, lines: countLines(text), module: rustModuleOf(file), defs: [], decls: [], types: [], impls: [],
    uses: new Map(), mods: [], macros: new Map(), includes: [], parseErrors: 0,
  }
  const tree = parser.parse(text)
  if (tree === null) return facts
  try {
    facts.parseErrors = errorCount(tree.rootNode)
    items(facts, tree.rootNode, facts.module, null, null, null)
  } finally {
    tree.delete()
  }
  return facts
}

function items(facts: RustFacts, node: TsNode, module: string[], container: string | null, trait: string | null, parent: number | null): void {
  for (const child of named(node)) item(facts, child, module, container, trait, parent)
}

function item(facts: RustFacts, child: TsNode, module: string[], container: string | null, trait: string | null, parent: number | null): void {
  {
    switch (child.type) {
      case 'mod_item': {
        const name = field(child, 'name')?.text
        const body = field(child, 'body')
        if (name !== undefined) facts.mods.push([...module, name])
        if (name !== undefined && body !== null) items(facts, body, [...module, name], null, null, parent)
        break
      }
      case 'impl_item': {
        const type = rustTypeName(field(child, 'type')?.text)
        const implTrait = rustTypeName(field(child, 'trait')?.text)
        if (type !== null) facts.impls.push({ type, trait: implTrait })
        const body = field(child, 'body')
        if (body !== null && type !== null) items(facts, body, module, type, implTrait, parent)
        break
      }
      case 'trait_item': {
        const name = field(child, 'name')?.text
        if (name !== undefined) facts.types.push({ name, module, kind: 'trait', fields: new Map(), start: child.startPosition.row + 1, end: child.endPosition.row + 1 })
        const body = field(child, 'body')
        if (body !== null && name !== undefined) items(facts, body, module, name, name, parent)
        break
      }
      case 'function_item':
        definition(facts, child, module, container, trait, parent)
        break
      case 'function_signature_item': {
        const name = field(child, 'name')?.text
        if (name !== undefined) facts.decls.push({ name, container, line: child.startPosition.row + 1 })
        break
      }
      case 'struct_item': case 'enum_item': case 'union_item': case 'type_item': {
        const name = field(child, 'name')?.text
        if (name === undefined) break
        const fields = new Map<string, string>()
        for (const decl of named(field(child, 'body'))) {
          if (decl.type !== 'field_declaration') continue
          const fname = field(decl, 'name')?.text
          const ftype = field(decl, 'type')?.text
          if (fname !== undefined && ftype !== undefined) fields.set(fname, ftype)
        }
        facts.types.push({ name, module, kind: child.type.replace('_item', ''), fields, start: child.startPosition.row + 1, end: child.endPosition.row + 1 })
        break
      }
      case 'use_declaration':
        for (const [name, path] of useNames(child.text)) facts.uses.set(name, path)
        facts.includes.push(child.text.replace(/^\s*(?:pub\s+)?use\s+|;\s*$/gu, '').trim())
        break
      case 'macro_definition': {
        const name = field(child, 'name')?.text
        if (name !== undefined) facts.macros.set(name, child.text)
        break
      }
      case 'attribute_item': case 'inner_attribute_item':
        break
      default:
        if (child.type === 'declaration_list' || child.type === 'ERROR') items(facts, child, module, container, trait, parent)
    }
  }
}

/** Names a `use` declaration brings in, with their full paths. */
export function useNames(text: string): [string, string[]][] {
  // spaces go except around `as` (marked with a character no path contains)
  const body = text.replace(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+/u, '').replace(/;\s*$/u, '').replace(/\s+as\s+/gu, '\u0001').replace(/\s+/gu, '')
  const out: [string, string[]][] = []
  const expand = (prefix: string[], part: string): void => {
    const brace = part.indexOf('{')
    if (brace >= 0 && part.endsWith('}')) {
      const head = part.slice(0, brace).replace(/::$/u, '')
      const inner = part.slice(brace + 1, -1)
      const next = head.length > 0 ? [...prefix, ...head.split('::')] : prefix
      let depth = 0
      let start = 0
      for (let i = 0; i <= inner.length; i++) {
        const ch = inner[i]
        if (ch === '{') depth++
        else if (ch === '}') depth--
        else if ((ch === ',' || i === inner.length) && depth === 0) {
          const piece = inner.slice(start, i)
          if (piece.length > 0) expand(next, piece)
          start = i + 1
        }
      }
      return
    }
    const alias = /^(.*)\u0001(\w+)$/u.exec(part)
    const path = (alias !== null ? alias[1]! : part).split('::').filter(Boolean)
    const last = path.at(-1)
    if (last === undefined || last === '*') return
    const name = alias !== null ? alias[2]! : last === 'self' ? prefix.at(-1) ?? last : last
    out.push([name, [...prefix, ...path.filter(p => p !== 'self')]])
  }
  expand([], body)
  return out
}

function params(list: TsNode | null): { params: RawParam[]; hasSelf: boolean } {
  const out: RawParam[] = []
  let hasSelf = false
  for (const p of named(list)) {
    if (p.type === 'self_parameter') { hasSelf = true; continue }
    if (p.type === 'variadic_parameter') { out.push({ name: null, type: '...', hasDefault: false, variadic: true }); continue }
    if (p.type !== 'parameter') continue
    const pattern = field(p, 'pattern')
    const name = pattern === null ? null : (/([A-Za-z_]\w*)\s*$/u.exec(pattern.text)?.[1] ?? null)
    out.push({ name, type: field(p, 'type')?.text ?? '', hasDefault: false, variadic: false })
  }
  return { params: out, hasSelf }
}

function definition(facts: RustFacts, node: TsNode, module: string[], container: string | null, trait: string | null, parent: number | null): void {
  const name = field(node, 'name')?.text
  const body = field(node, 'body')
  if (name === undefined || body === null) return
  const { params: ps, hasSelf } = params(field(node, 'parameters'))
  const def: RustDef = {
    name, module, container, trait, hasSelf, kind: container === null ? 'function' : 'method',
    start: node.startPosition.row + 1, end: node.endPosition.row + 1, startIndex: node.startIndex, endIndex: node.endIndex,
    params: ps, returnType: field(node, 'return_type')?.text ?? null, generic: field(node, 'type_parameters') !== null,
    parent, locals: new Map(), calls: [], macroCalls: [], cyclo: 1, unsafe: [],
    signature: collapse(facts.text.slice(node.startIndex, body.startIndex)), text: facts.text.slice(node.startIndex, node.endIndex),
  }
  if (/\bunsafe\b/u.test(def.signature)) def.unsafe.push('unsafe-fn')
  const index = facts.defs.length
  facts.defs.push(def)
  for (const p of ps) if (p.name !== null) def.locals.set(p.name, { type: p.type })
  const stack: TsNode[] = [body]
  const cache = new Map<string, RawCall | null>()
  while (stack.length > 0) {
    const n = stack.pop()!
    const t = n.type
    if (t === 'function_item') { definition(facts, n, module, null, null, index); continue }
    if (t === 'impl_item' || t === 'struct_item' || t === 'enum_item' || t === 'trait_item' || t === 'mod_item') { item(facts, n, module, null, null, index); continue }
    if (t === 'if_expression' || t === 'while_expression' || t === 'loop_expression' || t === 'for_expression' || t === 'try_expression') def.cyclo++
    else if (t === 'match_arm') def.cyclo++
    else if (t === 'binary_expression') { const op = field(n, 'operator')?.text; if (op === '&&' || op === '||') def.cyclo++ }
    if (t === 'unsafe_block' && !def.unsafe.includes('unsafe-block')) def.unsafe.push('unsafe-block')
    if (t === 'call_expression') {
      const call = toCall(n, cache, facts.text)
      if (call !== null) def.calls.push(call)
    } else if (t === 'macro_invocation') {
      const macro = field(n, 'macro')?.text.split('::').at(-1)
      if (macro !== undefined) def.macroCalls.push(macro)
      for (const tree of named(n)) if (tree.type === 'token_tree') def.calls.push(...lexicalCalls(tree.text, n.startPosition.row + 1))
    } else if (t === 'let_declaration') {
      const pattern = field(n, 'pattern')
      const id = pattern === null ? null : /([A-Za-z_]\w*)\s*$/u.exec(pattern.text.replace(/^mut\s+/u, ''))?.[1] ?? null
      if (id !== null && !def.locals.has(id)) {
        const type = field(n, 'type')?.text
        const value = field(n, 'value')
        def.locals.set(id, type !== undefined ? { type } : { auto: toExpr(value, cache, facts.text) })
      }
    } else if (t === 'for_expression') {
      const pattern = field(n, 'pattern')
      const id = pattern === null ? null : /^([A-Za-z_]\w*)$/u.exec(pattern.text)?.[1] ?? null
      if (id !== null && !def.locals.has(id)) def.locals.set(id, { elementOf: toExpr(field(n, 'value'), cache, facts.text), declared: null })
    } else if (t === 'closure_expression') {
      for (const p of named(field(n, 'parameters'))) {
        const pid = /^([A-Za-z_]\w*)/u.exec(p.text)?.[1]
        const ptype = field(p, 'type')?.text
        if (pid !== undefined && !def.locals.has(pid)) def.locals.set(pid, ptype !== undefined ? { type: ptype } : { auto: { k: 'unknown' } })
      }
    }
    const children = n.namedChildren
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]
      if (child !== null && child !== undefined && child.type !== 'line_comment' && child.type !== 'block_comment' && child.type !== 'token_tree') stack.push(child)
    }
  }
}

/** Calls inside a macro's token tree, found by token pattern (`name(`, `a::b(`, `.name(`). */
export function lexicalCalls(text: string, line: number): RawCall[] {
  const tokens = lex(text, 'rust').filter(t => t.k !== 'com')
  const out: RawCall[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok.k !== 'id' || tokens[i + 1]?.t !== '(') continue
    if (tokens[i - 1]?.t === '!' || tokens[i + 1]?.t === '!') continue
    const prev = tokens[i - 1]
    if (prev?.t === '.') { out.push({ form: 'member', name: tok.t, qualifier: [], receiver: { k: 'unknown' }, arrow: false, args: argsOf(tokens, i + 1), line, templateArgs: [], lexical: true }); continue }
    const qualifier: string[] = []
    let j = i - 1
    while (tokens[j]?.t === '::' && tokens[j - 1]?.k === 'id') { qualifier.unshift(tokens[j - 1]!.t); j -= 2 }
    if (qualifier.length === 0 && /^[A-Z]/u.test(tok.t)) continue // tuple struct or enum variant
    out.push({ form: qualifier.length > 0 ? 'qualified' : 'plain', name: tok.t, qualifier, receiver: null, arrow: false, args: argsOf(tokens, i + 1), line, templateArgs: [], lexical: true })
  }
  return out
}

function argsOf(tokens: { t: string }[], open: number): Expr[] {
  let depth = 0
  let count = 0
  let any = false
  for (let i = open; i < tokens.length; i++) {
    const t = tokens[i]!.t
    if (t === '(' || t === '[' || t === '{') { depth++; continue }
    if (t === ')' || t === ']' || t === '}') { depth--; if (depth === 0) break; continue }
    if (depth === 1 && t === ',') { count++; continue }
    if (depth >= 1) any = true
  }
  const n = any ? count + 1 : 0
  return Array.from({ length: n }, () => ({ k: 'unknown' }) as Expr)
}

function toCall(node: TsNode, cache: Map<string, RawCall | null>, text: string): RawCall | null {
  const key = `${node.startIndex}:${node.endIndex}`
  if (cache.has(key)) return cache.get(key) ?? null
  cache.set(key, null)
  let fn = field(node, 'function')
  const args = named(field(node, 'arguments')).map(arg => toExpr(arg, cache, text))
  const line = node.startPosition.row + 1
  let templateArgs: string[] = []
  if (fn !== null && fn.type === 'generic_function') { templateArgs = [field(fn, 'type_arguments')?.text ?? '']; fn = field(fn, 'function') }
  let call: RawCall | null = null
  if (fn !== null) {
    if (fn.type === 'identifier') call = { form: 'plain', name: fn.text, qualifier: [], receiver: null, arrow: false, args, line, templateArgs }
    else if (fn.type === 'scoped_identifier') {
      const path = fn.text.replace(/\s+/gu, '').replace(/<[^>]*>/gu, '').split('::').filter(Boolean)
      const name = path.pop()
      if (name !== undefined) call = { form: 'qualified', name, qualifier: path, receiver: null, arrow: false, args, line, templateArgs }
    } else if (fn.type === 'field_expression') {
      const value = field(fn, 'value')
      const name = field(fn, 'field')?.text
      if (name !== undefined) call = { form: 'member', name, qualifier: [], receiver: toExpr(value, cache, text), arrow: false, args, line, templateArgs }
    }
  }
  cache.set(key, call)
  return call
}

function toExpr(node: TsNode | null, cache: Map<string, RawCall | null>, text: string, depth = 0): Expr {
  if (node === null || depth > 30) return { k: 'unknown' }
  switch (node.type) {
    case 'identifier': return { k: 'id', name: node.text }
    case 'self': return { k: 'this' }
    case 'field_expression': {
      const name = field(node, 'field')?.text
      return name === undefined ? { k: 'unknown' } : { k: 'field', obj: toExpr(field(node, 'value'), cache, text, depth + 1), name, arrow: false }
    }
    case 'call_expression': { const call = toCall(node, cache, text); return call === null ? { k: 'unknown' } : { k: 'call', call } }
    case 'reference_expression': return toExpr(field(node, 'value'), cache, text, depth + 1)
    case 'unary_expression': return /^\*/u.test(node.text) ? toExpr(named(node).at(0) ?? null, cache, text, depth + 1) : { k: 'unknown' }
    case 'parenthesized_expression': return toExpr(named(node).at(0) ?? null, cache, text, depth + 1)
    case 'struct_expression': return { k: 'cast', type: field(node, 'name')?.text ?? '' }
    case 'string_literal': case 'raw_string_literal': return { k: 'lit', type: 'strlit' }
    case 'integer_literal': return { k: 'lit', type: 'int' }
    case 'float_literal': return { k: 'lit', type: 'double' }
    case 'boolean_literal': return { k: 'lit', type: 'bool' }
    case 'try_expression': return toExpr(named(node).at(0) ?? null, cache, text, depth + 1)
    case 'index_expression': return { k: 'sub', e: toExpr(named(node).at(0) ?? null, cache, text, depth + 1) }
    default: return { k: 'unknown' }
  }
}

// ------------------------------------------------------------------ resolution

interface Rec { def: RustDef; facts: RustFacts; id: string; index: number }

export interface RustResult { definitions: Definition[]; edges: CallEdge[]; externals: External[]; types: TypeDef[]; overApproximate: number }

export function resolveRust(files: readonly RustFacts[]): RustResult {
  const recs: Rec[] = []
  const ids = new Set<string>()
  for (const facts of files) facts.defs.forEach((def, index) => {
    let id = `${facts.file}#${def.start}:${def.name}`
    for (let n = 2; ids.has(id); n++) id = `${facts.file}#${def.start}:${def.name}~${n}`
    ids.add(id)
    recs.push({ def, facts, id, index })
  })
  const methods = new Map<string, Map<string, Rec[]>>()   // type or trait -> name -> defs
  const free = new Map<string, Rec[]>()
  for (const rec of recs) {
    if (rec.def.container !== null) {
      const byName = methods.get(rec.def.container) ?? new Map<string, Rec[]>()
      pushTo(byName, rec.def.name, rec)
      methods.set(rec.def.container, byName)
    } else pushTo(free, rec.def.name, rec)
  }
  const implementors = new Map<string, Set<string>>()     // trait -> types
  const traitsOf = new Map<string, Set<string>>()         // type -> traits
  for (const facts of files) for (const impl of facts.impls) {
    if (impl.trait === null) continue
    implementors.set(impl.trait, (implementors.get(impl.trait) ?? new Set()).add(impl.type))
    traitsOf.set(impl.type, (traitsOf.get(impl.type) ?? new Set()).add(impl.trait))
  }
  const typeByName = new Map<string, RustType>()
  for (const facts of files) for (const type of facts.types) if (!typeByName.has(type.name)) typeByName.set(type.name, type)
  const modules = new Set<string>()
  for (const facts of files) { modules.add(facts.module.join('::')); for (const m of facts.mods) modules.add(m.join('::')) }
  const isTrait = (name: string): boolean => typeByName.get(name)?.kind === 'trait'

  const methodsOf = (type: string, name: string): Rec[] => {
    const own = methods.get(type)?.get(name) ?? []
    if (isTrait(type)) {
      const out = [...own]
      for (const impl of implementors.get(type) ?? []) for (const rec of methods.get(impl)?.get(name) ?? []) if (!out.includes(rec)) out.push(rec)
      return out
    }
    if (own.length > 0) return own
    for (const trait of traitsOf.get(type) ?? []) {
      const found = methods.get(trait)?.get(name)
      if (found !== undefined && found.length > 0) return found
    }
    return []
  }
  const allMethods = (name: string): Rec[] => {
    const out: Rec[] = []
    for (const byName of methods.values()) for (const rec of byName.get(name) ?? []) out.push(rec)
    return out
  }
  const typing = new Set<Expr>()
  const typeOf = (expr: Expr, rec: Rec, depth = 0): string | null => {
    if (depth > 16 || typing.has(expr)) return null
    typing.add(expr)
    try {
      switch (expr.k) {
        case 'this': return rec.def.container
        case 'cast': return rustTypeName(expr.type)
        case 'id': {
          const local = rec.def.locals.get(expr.name)
          if (local === undefined) return null
          if ('type' in local) return selfType(elementName(local.type), rec)
          if ('auto' in local) return typeOf(local.auto, rec, depth + 1)
          const range = typeOf(local.elementOf, rec, depth + 1)
          return range
        }
        case 'field': {
          const owner = typeOf(expr.obj, rec, depth + 1)
          const ftype = owner === null ? undefined : typeByName.get(owner)?.fields.get(expr.name)
          return ftype === undefined ? null : elementName(ftype)
        }
        case 'call': {
          const targets = resolveCall(expr.call, rec)
          const types = new Set(targets.map(t => selfType(rustTypeName(stripResult(t.def.returnType)), t)))
          if (types.size === 1) return [...types][0] ?? null
          if (expr.call.form === 'qualified' && ['new', 'default', 'from', 'with_capacity'].includes(expr.call.name)) return expr.call.qualifier.at(-1) ?? null
          return null
        }
        case 'sub': return typeOf(expr.e, rec, depth + 1)
        default: return null
      }
    } finally {
      typing.delete(expr)
    }
  }
  const memo = new WeakMap<RawCall, Rec[]>()
  const arityOk = (target: Rec, n: number, ufcs: boolean): boolean => {
    const fixed = target.def.params.filter(p => !p.variadic).length
    const max = target.def.params.some(p => p.variadic) ? VARIADIC : fixed
    if (n >= fixed && n <= max) return true
    return ufcs && target.def.hasSelf && n - 1 >= fixed && n - 1 <= max
  }
  const resolveCall = (call: RawCall, rec: Rec): Rec[] => {
    const cached = memo.get(call)
    if (cached !== undefined) return cached
    memo.set(call, [])
    let list: Rec[] = []
    let ufcs = false
    if (call.form === 'member') {
      const type = call.receiver === null ? null : typeOf(call.receiver, rec)
      list = type !== null && (methods.has(type) || typeByName.has(type)) ? methodsOf(type, call.name).filter(r => r.def.hasSelf) : type !== null && STD_ROOTS.has(type) ? [] : allMethods(call.name).filter(r => r.def.hasSelf)
    } else if (call.form === 'qualified') {
      let path = call.qualifier.filter(p => p !== 'crate' && p !== 'super' && p !== 'self')
      const head = path[0]
      if (head !== undefined && (STD_ROOTS.has(head) && !typeByName.has(head) && !modules.has(head))) list = []
      else {
        if (path.at(-1) === 'Self' && rec.def.container !== null) path = [...path.slice(0, -1), rec.def.container]
        const owner = path.at(-1)!
        if (typeByName.has(owner) || methods.has(owner)) { list = methodsOf(owner, call.name); ufcs = true }
        else {
          const imported = rec.facts.uses.get(owner)
          const modPath = imported !== undefined ? imported.filter(p => p !== 'crate' && p !== 'super' && p !== 'self') : path
          const inModule = (free.get(call.name) ?? []).filter(r => r.def.module.join('::').endsWith(modPath.join('::')))
          list = inModule.length > 0 ? inModule : (free.get(call.name) ?? [])
        }
      }
    } else {
      const local = (free.get(call.name) ?? []).filter(r => r.def.module.join('::') === rec.def.module.join('::') && (r.def.parent === null || r.def.parent === rec.def.parent || r.def.parent === rec.index))
      if (local.length > 0) list = local
      else {
        const imported = rec.facts.uses.get(call.name)
        const all = free.get(call.name) ?? []
        if (imported !== undefined) {
          const modPath = imported.slice(0, -1).filter(p => p !== 'crate' && p !== 'super' && p !== 'self')
          const hit = all.filter(r => r.def.module.join('::').endsWith(modPath.join('::')))
          list = hit.length > 0 ? hit : imported[0] !== undefined && STD_ROOTS.has(imported[0]) ? [] : all
        } else list = all
      }
    }
    const out = list.filter(target => arityOk(target, call.args.length, ufcs))
    memo.set(call, out)
    return out
  }
  const selfType = (name: string | null, rec: Rec): string | null => (name === 'Self' ? rec.def.container : name)

  const edges: CallEdge[] = []
  const seen = new Set<string>()
  let overApproximate = 0
  for (const rec of recs) for (const call of rec.def.calls) {
    const targets = resolveCall(call, rec)
    if (targets.length > 1) overApproximate++
    for (const target of targets) {
      const key = `${rec.id}\u0000${target.id}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({ from: rec.id, to: target.id, line: call.line, candidates: targets.length })
    }
  }
  const definitions = recs.map((rec): Definition => {
    const d = rec.def
    const fixed = d.params.filter(p => !p.variadic).length
    const macroHeavy = d.macroCalls.some(m => CONTROL_MACROS.has(m) || files.some(f => RUST_CONTROL.test(f.macros.get(m) ?? "")))
    const parent = d.parent === null ? null : recs.find(r => r.facts === rec.facts && r.index === d.parent)?.id ?? null
    return {
      id: rec.id, lang: 'rust', name: d.name, qualified: [...d.module, ...(d.container !== null ? [d.container] : []), d.name].join('::'), container: d.container, kind: d.kind,
      file: rec.facts.file, start: d.start, end: d.end, startIndex: d.startIndex, endIndex: d.endIndex,
      arity: [fixed, d.params.some(p => p.variadic) ? VARIADIC : fixed], signature: d.signature, returnType: d.returnType, template: d.generic,
      macroDefined: null, macroHeavy, parent, test: isTestPath(rec.facts.file) || /#\[cfg\(test\)\]|#\[test\]/u.test(rec.facts.text.slice(Math.max(0, d.startIndex - 80), d.startIndex)),
      metrics: { loc: codeLines(d.text), cyclo: d.cyclo, macros: d.macroCalls.length, unsafe: d.unsafe }, hash: sha256(d.text),
    }
  })
  const externals: External[] = []
  const defined = new Set(recs.map(r => `${r.def.container ?? ''}::${r.def.name}`))
  for (const facts of files) for (const decl of facts.decls) {
    // a trait method without a default is satisfied by its impls
    const key = `${decl.container ?? ''}::${decl.name}`
    const implemented = decl.container !== null && [...(implementors.get(decl.container) ?? [])].some(t => defined.has(`${t}::${decl.name}`))
    if (!defined.has(key) && !implemented) externals.push({ name: decl.name, qualified: key.replace(/^::/u, ''), file: facts.file, line: decl.line })
  }
  const types: TypeDef[] = []
  for (const facts of files) for (const t of facts.types) types.push({ name: t.name, qualified: [...t.module, t.name].join('::'), kind: t.kind, file: facts.file, start: t.start, end: t.end })
  void dirname
  return { definitions, edges, externals, types, overApproximate }
}

function stripResult(text: string | null): string | null {
  if (text === null) return null
  const m = /^(?:Option|Result|Box|Rc|Arc)\s*<\s*([^,>]+)/u.exec(text.trim())
  return m !== null ? m[1]! : text
}

/** The element or pointee type name through references, `dyn`, `Vec<..>`, `Box<..>`, slices and arrays. */
function elementName(type: string): string | null {
  let t = type.trim()
  for (let guard = 0; guard < 8; guard++) {
    const before = t
    t = t.replace(/^&\s*(?:'\w+\s+)?(?:mut\s+)?/u, '').replace(/^(?:dyn|impl)\s+/u, '').trim()
    const wrapper = /^(?:Vec|VecDeque|Option|Box|Rc|Arc|RefCell|Cell|Mutex)\s*<([\s\S]*)>$/u.exec(t)
    if (wrapper !== null) t = wrapper[1]!.trim()
    const slice = /^\[\s*([^;\]]+?)\s*(?:;[^\]]*)?\]$/u.exec(t)
    if (slice !== null) t = slice[1]!.trim()
    if (t === before) break
  }
  return rustTypeName(t)
}
