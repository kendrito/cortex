/**
 * C and C++ extraction from a tree-sitter tree (tier 2): function-level definitions with exact
 * ranges, declarations (for header pairing, default arguments and externals), classes with their
 * bases, fields and typedefs, includes, using declarations, macros, and per definition the call
 * sites (with receiver and argument expressions), locals, macro invocations and metrics.
 *
 * Definitions: every function, method, constructor, destructor, operator and function template
 * with a compound body, including those in class bodies, class templates, anonymous namespaces,
 * preprocessor branches and local classes. `= default`, `= delete` and pure virtual members are
 * declarations. A definition written through a function-like macro whose expansion ends in
 * `<param>(...)` gets the macro argument as its name (`TEST_CASE(name) { ... }`).
 */

import type { DefKind, Lang } from '../types.js'
import { countLines, lineStarts } from '../util.js'
import type { Expr, FileFacts, LocalType, RawCall, RawClass, RawDecl, RawDef, RawParam } from './facts.js'
import { emptyFacts } from './facts.js'
import { STD_CONTROL_MACROS, elideEmptyMacros, lex, macrosOf } from './lexer.js'
import type { MacroDef, Token } from './lexer.js'
import type { TsNode, TsParser } from './treesitter.js'
import { errorCount } from './treesitter.js'

const CASTS = new Set(['static_cast', 'dynamic_cast', 'reinterpret_cast', 'const_cast', 'bit_cast'])
const CLASS_NODES = new Set(['class_specifier', 'struct_specifier', 'union_specifier'])
const CONTAINERS = new Set(['translation_unit', 'declaration_list', 'preproc_if', 'preproc_ifdef', 'preproc_else', 'preproc_elif', 'preproc_elifdef', 'linkage_specification', 'ERROR'])
const BRANCHES = new Set(['if_statement', 'for_statement', 'for_range_loop', 'while_statement', 'do_statement', 'catch_clause', 'conditional_expression'])

function named(node: TsNode | null): TsNode[] {
  const out: TsNode[] = []
  if (node === null) return out
  for (const child of node.namedChildren) if (child !== null && child !== undefined && child.type !== 'comment') out.push(child)
  return out
}
const field = (node: TsNode | null, name: string): TsNode | null => (node === null ? null : node.childForFieldName(name))
const collapse = (text: string, max = 300): string => {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

/** The identifier a declarator finally names (through pointer, reference, array, init and parentheses). */
function innermost(node: TsNode | null): TsNode | null {
  let current = node
  for (let guard = 0; current !== null && guard < 16; guard++) {
    switch (current.type) {
      case 'identifier': case 'field_identifier': case 'type_identifier': case 'destructor_name': case 'operator_name': case 'namespace_identifier':
        return current
      case 'init_declarator': case 'pointer_declarator': case 'array_declarator': case 'function_declarator': case 'attributed_declarator':
        current = field(current, 'declarator') ?? named(current).at(0) ?? null
        break
      case 'reference_declarator': case 'parenthesized_declarator':
        current = named(current).at(-1) ?? null
        break
      case 'qualified_identifier':
        current = field(current, 'name')
        break
      case 'template_function': case 'template_method':
        current = field(current, 'name')
        break
      default:
        return null
    }
  }
  return null
}

/** The function declarator inside a definition's declarator, and the name node it names. */
function functionDeclarator(node: TsNode | null): TsNode | null {
  let current = node
  for (let guard = 0; current !== null && guard < 16; guard++) {
    if (current.type === 'function_declarator') return current
    if (current.type === 'pointer_declarator' || current.type === 'attributed_declarator') current = field(current, 'declarator')
    else if (current.type === 'reference_declarator' || current.type === 'parenthesized_declarator') current = named(current).at(-1) ?? null
    else return null
  }
  return null
}

/** Split a (possibly qualified) name node into scope components and the simple name. */
function splitName(node: TsNode | null): { qualifier: string[]; name: string } | null {
  if (node === null) return null
  const qualifier: string[] = []
  let current: TsNode | null = node
  for (let guard = 0; current !== null && guard < 16; guard++) {
    if (current.type === 'qualified_identifier') {
      const scope = field(current, 'scope')
      if (scope !== null) qualifier.push(scope.type === 'template_type' ? (field(scope, 'name')?.text ?? scope.text) : scope.text.replace(/\s+/gu, ''))
      current = field(current, 'name')
      continue
    }
    if (current.type === 'template_function' || current.type === 'template_method') {
      return { qualifier, name: (field(current, 'name')?.text ?? current.text).trim() }
    }
    if (current.type === 'destructor_name') return { qualifier, name: current.text.replace(/\s+/gu, '') }
    if (current.type === 'operator_name' || current.type === 'operator_cast') return { qualifier, name: current.text.replace(/\s+/gu, '') }
    return { qualifier, name: current.text.trim() }
  }
  return null
}

interface Ctx {
  scope: string[]
  cls: RawClass | null
  templateParams: string[]
  requires: { param: string; member: string }[]
  parent: number | null
}

/** `static void name()`: a function-like macro whose expansion ends in `<param>(...)` defines a function. */
const DEFINING = /^[\w\s*&:<>,]*?\b([A-Za-z_]\w*)\s*\(([^()]*)\)\s*$/u

/**
 * The text tree-sitter reads, same length as the source (every offset and line stays valid):
 * empty object-like macros blanked, and a definition written through a function-like macro
 * (`TEST_CASE(name) {`) replaced by its expansion (`static void name()`), padded with spaces,
 * when the expansion is not longer than the invocation. `defining` maps the offset of each
 * expanded definition to its macro.
 */
export function prepareCFamilyText(source: string, sharedMacros: readonly MacroDef[] = []): { text: string; tokens: Token[]; macros: MacroDef[]; table: Map<string, MacroDef>; defining: Map<number, string> } {
  const tokens = lex(source, 'c')
  const starts = lineStarts(source)
  const macros = macrosOf(tokens, starts)
  const table = new Map<string, MacroDef>()
  for (const macro of [...sharedMacros, ...macros]) if (macro.params !== null) table.set(macro.name, macro)
  let text = elideEmptyMacros(source, tokens, sharedMacros)
  const defining = new Map<number, string>()
  const sig = tokens.filter(t => t.k !== 'com' && t.k !== 'pp')
  const edits: { s: number; e: number; text: string; macro: string }[] = []
  for (let i = 0; i < sig.length; i++) {
    const tok = sig[i]!
    const macro = tok.k === 'id' ? table.get(tok.t) : undefined
    if (macro === undefined || macro.params === null || sig[i + 1]?.t !== '(') continue
    const m = DEFINING.exec(macro.body)
    if (m === null || !macro.params.includes(m[1]!)) continue
    let depth = 0
    let close = -1
    for (let j = i + 1; j < sig.length; j++) {
      if (sig[j]!.t === '(') depth++
      else if (sig[j]!.t === ')') { depth--; if (depth === 0) { close = j; break } }
    }
    if (close < 0 || sig[close + 1]?.t !== '{') continue
    const prev = sig[i - 1]
    if (prev !== undefined && ![';', '}', '{'].includes(prev.t) && prev.k !== 'pp') continue // only at declaration level
    const argsText = source.slice(sig[i + 1]!.e, sig[close]!.s)
    const args = argsText.split(',').map(a => a.trim())
    let expansion = macro.body
    macro.params.forEach((param, k) => { if (/^[A-Za-z_]\w*$/u.test(param)) expansion = expansion.replace(new RegExp(`\\b${param}\\b`, 'gu'), args[k] ?? '') })
    const span = sig[close]!.e - tok.s
    if (expansion.length > span || expansion.includes('\n')) continue
    edits.push({ s: tok.s, e: sig[close]!.e, text: expansion.padEnd(span, ' '), macro: macro.name })
    i = close
  }
  if (edits.length > 0) {
    let out = ''
    let at = 0
    for (const edit of edits) { out += text.slice(at, edit.s) + edit.text; at = edit.e; defining.set(edit.s, edit.macro) }
    text = out + text.slice(at)
  }
  return { text, tokens, macros, table, defining }
}

/** Extract the facts of one C or C++ file. */
export function extractCFamily(parser: TsParser, file: string, source: string, lang: Lang, sharedMacros: readonly MacroDef[] = []): FileFacts {
  const prepared = prepareCFamilyText(source, sharedMacros)
  const text = prepared.text
  const facts = emptyFacts(file, lang, source, countLines(source))
  facts.macros = prepared.macros
  const macroTable = prepared.table

  const tree = parser.parse(text)
  if (tree === null) return facts
  try {
    const root = tree.rootNode
    facts.parseErrors = errorCount(root)
    const extractor = new Extractor(facts, text, macroTable, prepared.defining)
    extractor.container(root, { scope: [], cls: null, templateParams: [], requires: [], parent: null })
  } finally {
    tree.delete()
  }
  return facts
}

class Extractor {
  private readonly callCache = new Map<string, RawCall | null>()
  constructor(private readonly facts: FileFacts, private readonly text: string, private readonly macros: Map<string, MacroDef>, private readonly defining: ReadonlyMap<number, string> = new Map()) {}

  /** Items of a translation unit, namespace body, linkage block, preprocessor branch or error node. */
  container(node: TsNode, ctx: Ctx): void {
    for (const child of named(node)) this.item(child, ctx)
  }

  private item(node: TsNode, ctx: Ctx): void {
    switch (node.type) {
      case 'namespace_definition': {
        const name = field(node, 'name')?.text.replace(/\s+/gu, '') ?? '(anonymous)'
        const body = field(node, 'body')
        if (body !== null) this.container(body, { ...ctx, scope: [...ctx.scope, ...name.split('::')] })
        return
      }
      case 'linkage_specification': {
        const body = field(node, 'body')
        if (body !== null) { if (body.type === 'declaration_list') this.container(body, ctx); else this.item(body, ctx) }
        return
      }
      case 'template_declaration': {
        const params = field(node, 'parameters')
        const names = params === null ? [] : templateParamNames(params)
        const requires = params === null ? [] : sfinaeRequirements(params.text)
        const inner = { ...ctx, templateParams: [...ctx.templateParams, ...names], requires: [...ctx.requires, ...requires] }
        for (const child of named(node)) if (child !== params) this.item(child, inner)
        return
      }
      case 'function_definition':
        this.definition(node, ctx)
        return
      case 'class_specifier': case 'struct_specifier': case 'union_specifier':
        this.klass(node, ctx)
        return
      case 'enum_specifier': {
        const name = field(node, 'name')?.text
        if (name !== undefined && field(node, 'body') !== null) {
          this.facts.classes.push({
            name, scope: ctx.scope, kind: 'enum', bases: [], fields: new Map(), typedefs: new Map(), templateParams: [],
            start: node.startPosition.row + 1, end: node.endPosition.row + 1, parent: ctx.parent,
          })
        }
        return
      }
      case 'declaration': case 'field_declaration':
        this.declaration(node, ctx)
        return
      case 'type_definition': {
        const type = field(node, 'type')
        if (type !== null && CLASS_NODES.has(type.type) && field(type, 'body') !== null) this.klass(type, ctx)
        for (const decl of node.childrenForFieldName('declarator')) {
          if (decl === null) continue
          const id = innermost(decl)
          if (id !== null && type !== null) this.alias(ctx, id.text, this.typeTextAround(node, decl, id))
        }
        return
      }
      case 'alias_declaration': {
        const name = field(node, 'name')?.text
        const type = field(node, 'type')?.text
        if (name !== undefined && type !== undefined) this.alias(ctx, name, type)
        return
      }
      case 'using_declaration': {
        const flat = node.text.replace(/\s+/gu, ' ')
        const ns = /^using namespace ([\w:]+)/u.exec(flat)
        if (ns !== null) { this.facts.usingNamespaces.push(ns[1]!); return }
        const decl = /^using ([\w:]+)::(\w+)\s*;?$/u.exec(flat)
        if (decl !== null) this.facts.usingDecls.set(decl[2]!, decl[1]!)
        return
      }
      case 'preproc_include': {
        const path = field(node, 'path')?.text
        if (path !== undefined) this.facts.includes.push(path.replace(/^["<]|[">]$/gu, ''))
        return
      }
      default:
        if (CONTAINERS.has(node.type)) this.container(node, ctx)
    }
  }

  private alias(ctx: Ctx, name: string, type: string): void {
    if (ctx.cls !== null) ctx.cls.typedefs.set(name, type)
    else this.facts.aliases.set(name, type)
  }

  /** Type text of a declarator's entity: everything of the declaration except the name and any initializer. */
  private typeTextAround(decl: TsNode, declarator: TsNode, id: TsNode): string {
    const before = this.text.slice(decl.startIndex, id.startIndex)
    let end = declarator.endIndex
    if (declarator.type === 'init_declarator') end = (field(declarator, 'declarator') ?? declarator).endIndex
    const after = id.endIndex < end ? this.text.slice(id.endIndex, end) : ''
    // drop earlier declarators of a multi-declarator line: keep from the type field on
    const type = field(decl, 'type')
    let head = type !== null && type.startIndex >= decl.startIndex ? this.text.slice(decl.startIndex, type.endIndex) : before
    if (type !== null && (CLASS_NODES.has(type.type) || type.type === 'enum_specifier') && field(type, 'body') !== null) {
      head = field(type, 'name')?.text ?? 'unknown' // `struct X { ... } x;` is of type X
    }
    const mods = this.text.slice(type !== null ? type.endIndex : decl.startIndex, id.startIndex).replace(/[^*&]/gu, '')
    return `${head} ${mods}${after.replace(/[^*&[\]]/gu, '').replace(/\[\]/gu, '*')}`.trim() || before.trim()
  }

  private declaration(node: TsNode, ctx: Ctx): void {
    const type = field(node, 'type')
    if (type !== null && CLASS_NODES.has(type.type) && field(type, 'body') !== null) this.klass(type, ctx)
    if (type !== null && type.type === 'enum_specifier') this.item(type, ctx)
    const pure =/=\s*(?:0|delete|default)\s*;?\s*$/u.test(node.text)
    for (const decl of node.childrenForFieldName('declarator')) {
      if (decl === null) continue
      const fn = functionDeclarator(decl.type === 'init_declarator' ? field(decl, 'declarator') : decl)
      if (fn !== null) {
        const split = splitName(field(fn, 'declarator'))
        if (split === null) continue
        const container = ctx.cls !== null ? ctx.cls.name : split.qualifier.at(-1) ?? null
        this.facts.decls.push({
          name: split.name, scope: ctx.scope, qualifier: split.qualifier, container,
          line: node.startPosition.row + 1, params: this.params(field(fn, 'parameters')), pure,
        })
        continue
      }
      const id = innermost(decl)
      if (id === null) continue
      const typeText = this.typeTextAround(node, decl, id)
      if (ctx.cls !== null && node.type === 'field_declaration') ctx.cls.fields.set(id.text, typeText)
      else if (ctx.cls === null) this.facts.globals.set(id.text, typeText)
    }
  }

  private klass(node: TsNode, ctx: Ctx): void {
    const nameNode = field(node, 'name')
    const body = field(node, 'body')
    if (body === null) return
    const name = nameNode === null ? '(anonymous)' : nameNode.type === 'template_type' ? (field(nameNode, 'name')?.text ?? nameNode.text) : (splitName(nameNode)?.name ?? nameNode.text)
    const bases: string[] = []
    for (const child of named(node)) {
      if (child.type !== 'base_class_clause') continue
      for (const base of named(child)) {
        if (base.type === 'access_specifier' || base.type === 'virtual') continue
        const baseName = base.type === 'template_type' ? (field(base, 'name')?.text ?? base.text) : base.type === 'qualified_identifier' ? (splitName(base)?.name ?? base.text) : base.text
        const simple = baseName.replace(/<[\s\S]*$/u, '').split('::').at(-1)?.trim()
        if (simple !== undefined && /^[A-Za-z_]\w*$/u.test(simple)) bases.push(simple)
      }
    }
    const cls: RawClass = {
      name, scope: ctx.scope, kind: node.type.replace('_specifier', ''), bases, fields: new Map(), typedefs: new Map(),
      templateParams: ctx.templateParams, start: node.startPosition.row + 1, end: node.endPosition.row + 1, parent: ctx.parent,
    }
    this.facts.classes.push(cls)
    const inner: Ctx = { scope: [...ctx.scope, name], cls, templateParams: ctx.templateParams, requires: [], parent: ctx.parent }
    for (const child of named(body)) {
      if (child.type === 'template_declaration' || child.type === 'function_definition' || child.type === 'declaration' || child.type === 'field_declaration'
        || child.type === 'type_definition' || child.type === 'alias_declaration' || child.type === 'using_declaration' || CLASS_NODES.has(child.type)
        || child.type.startsWith('preproc_')) {
        if (child.type.startsWith('preproc_') && child.type !== 'preproc_include') { this.container(child, inner); continue }
        this.item(child, inner)
      }
    }
  }

  private params(list: TsNode | null): RawParam[] {
    const out: RawParam[] = []
    for (const param of named(list)) {
      if (param.type === 'variadic_parameter' || param.type === 'variadic_parameter_declaration' || param.text.trim() === '...') {
        out.push({ name: null, type: '...', hasDefault: false, variadic: true })
        continue
      }
      if (param.type !== 'parameter_declaration' && param.type !== 'optional_parameter_declaration') continue
      const declarator = field(param, 'declarator')
      const id = declarator === null ? null : innermost(declarator)
      let type: string
      if (id === null) type = param.text
      else {
        const before = this.text.slice(param.startIndex, id.startIndex)
        const after = declarator === null ? '' : this.text.slice(id.endIndex, declarator.endIndex)
        type = `${before}${after.replace(/[^*&[\]]/gu, '').replace(/\[[^\]]*\]/gu, '*')}`
      }
      if (param.type === 'optional_parameter_declaration') {
        const def = field(param, 'default_value')
        if (def !== null && id === null) type = this.text.slice(param.startIndex, def.startIndex).replace(/=\s*$/u, '')
      }
      if (/^\s*void\s*$/u.test(type) && id === null) continue
      out.push({ name: id?.text ?? null, type: type.replace(/\s+/gu, ' ').trim(), hasDefault: param.type === 'optional_parameter_declaration', variadic: false })
    }
    return out
  }

  private definition(node: TsNode, ctx: Ctx): void {
    const body = field(node, 'body')
    if (body === null || (body.type !== 'compound_statement' && body.type !== 'try_statement' && body.type !== 'function_try_block')) {
      // `= default`, `= delete`, pure virtual: a declaration with no body expected
      this.declaration(node, ctx)
      return
    }
    const declarator = field(node, 'declarator')
    const fn = functionDeclarator(declarator)
    if (fn === null) return
    let split = splitName(field(fn, 'declarator'))
    if (split === null) return
    let params = this.params(field(fn, 'parameters'))
    let returnType: string | null = null
    const type = field(node, 'type')
    if (type !== null) {
      const mods = declarator === null ? '' : this.text.slice(declarator.startIndex, fn.startIndex).replace(/[^*&]/gu, '')
      returnType = `${this.text.slice(node.startIndex, type.endIndex)} ${mods}`.replace(/\s+/gu, ' ').trim()
    }
    // a definition produced by a function-like macro: NAME(arg) { ... }
    let macroDefined: string | null = null
    const macro = split.qualifier.length === 0 ? this.macros.get(split.name) : undefined
    if (macro !== undefined && macro.params !== null) {
      const m = /(?:^|[\s*&])([A-Za-z_]\w*)\s*\(([^()]*)\)\s*$/u.exec(macro.body)
      const index = m === null ? -1 : macro.params.indexOf(m[1]!)
      const args = (field(fn, 'parameters')?.text ?? '()').replace(/^\(|\)$/gu, '').split(',').map(a => a.trim())
      const real = index >= 0 ? args[index] : undefined
      if (m !== null && real !== undefined && /^[A-Za-z_]\w*$/u.test(real)) {
        macroDefined = split.name
        split = { qualifier: [], name: real }
        const inner = (m[2] ?? '').trim()
        params = inner.length === 0 || inner === 'void' ? [] : inner.split(',').map(p => ({ name: null, type: p.trim(), hasDefault: false, variadic: p.trim() === '...' }))
        const ret = macro.body.slice(0, macro.body.length - m[0].length + (m[0].length - m[0].trimStart().length)).trim()
        returnType = ret.replace(/\b(?:static|inline|extern)\b/gu, '').trim() || null
      }
    }
    let outer = node
    while (outer.parent !== null && outer.parent.type === 'template_declaration') outer = outer.parent
    const expandedFrom = this.defining.get(outer.startIndex)
    if (expandedFrom !== undefined) macroDefined = expandedFrom
    const container = ctx.cls !== null && split.qualifier.length === 0 ? ctx.cls.name : split.qualifier.at(-1) ?? (ctx.cls?.name ?? null)
    const kind: DefKind = split.name.startsWith('~') ? 'destructor'
      : split.name.startsWith('operator') && !/^operator\w/u.test(split.name.replace(/^operator\s*/u, 'operator')) ? 'operator'
        : container !== null && split.name === container ? 'constructor'
          : container !== null ? 'method' : 'function'
    const def: RawDef = {
      name: split.name, scope: ctx.scope, qualifier: split.qualifier, container, kind,
      start: outer.startPosition.row + 1, end: node.endPosition.row + 1, startIndex: outer.startIndex, endIndex: node.endIndex,
      params, returnType, template: outer !== node || ctx.templateParams.length > 0, templateParams: ctx.templateParams, requires: ctx.requires,
      macroDefined, parent: ctx.parent, locals: new Map(), calls: [], macroCalls: [], cyclo: 1, unsafe: [],
      signature: collapse(this.text.slice(outer.startIndex, body.startIndex)), text: this.facts.text.slice(outer.startIndex, node.endIndex),
    }
    const index = this.facts.defs.length
    this.facts.defs.push(def)
    for (const param of params) if (param.name !== null) def.locals.set(param.name, { type: param.type })
    // the body, the member initializers and default arguments: calls, locals, metrics, local classes
    const roots: TsNode[] = [body]
    for (const child of named(node)) if (child.type === 'field_initializer_list') roots.push(child)
    const innerCtx: Ctx = { scope: [...ctx.scope, ...split.qualifier, split.name], cls: null, templateParams: [], requires: [], parent: index }
    for (const root of roots) this.body(root, def, innerCtx)
  }

  private body(root: TsNode, def: RawDef, ctx: Ctx): void {
    const stack: TsNode[] = [root]
    const unsafe = new Set<string>()
    while (stack.length > 0) {
      const node = stack.pop()!
      const t = node.type
      if (CLASS_NODES.has(t) && field(node, 'body') !== null) { this.klass(node, ctx); continue }
      if (t === 'function_definition' || t === 'template_declaration') { this.item(node, ctx); continue }
      if (BRANCHES.has(t)) def.cyclo++
      else if (t === 'case_statement' && !/^\s*default\b/u.test(node.text)) def.cyclo++
      else if (t === 'binary_expression') { const op = field(node, 'operator')?.text; if (op === '&&' || op === '||') def.cyclo++ }
      if (t === 'goto_statement') unsafe.add('goto')
      else if (t === 'gnu_asm_expression' || t === 'asm_statement') unsafe.add('inline-asm')
      else if (t === 'new_expression') unsafe.add('raw-new')
      else if (t === 'delete_expression') unsafe.add('raw-delete')
      else if (t === 'pointer_expression' && field(node, 'operator')?.text === '&') unsafe.add('address-of')
      if (t === 'call_expression') {
        const fnNode = field(node, 'function')
        const callee = fnNode === null ? null : splitName(fnNode.type === 'field_expression' ? null : fnNode)
        if (callee !== null && callee.qualifier.length === 0 && (this.macros.has(callee.name) || STD_CONTROL_MACROS.has(callee.name))) {
          def.macroCalls.push(callee.name)
        } else {
          const call = this.toCall(node)
          if (call !== null) {
            def.calls.push(call)
            if (['malloc', 'calloc', 'realloc', 'free', 'memcpy', 'memmove', 'memset'].includes(call.name)) unsafe.add('manual-memory')
            if (['setjmp', 'longjmp'].includes(call.name)) unsafe.add('setjmp')
            if (call.name === 'reinterpret_cast') unsafe.add('reinterpret-cast')
          } else if (fnNode !== null && /^reinterpret_cast\b/u.test(fnNode.text)) unsafe.add('reinterpret-cast')
        }
      } else if (t === 'declaration') {
        this.locals(node, def)
      } else if (t === 'for_range_loop') {
        this.rangeLocal(node, def)
      } else if (t === 'lambda_expression') {
        const decl = field(node, 'declarator')
        const params = this.params(decl === null ? null : field(decl, 'parameters'))
        for (const param of params) if (param.name !== null && !def.locals.has(param.name)) def.locals.set(param.name, { type: param.type })
      }
      const children = node.namedChildren
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i]
        if (child !== null && child !== undefined && child.type !== 'comment') stack.push(child)
      }
    }
    for (const u of unsafe) if (!def.unsafe.includes(u)) def.unsafe.push(u)
  }

  private locals(node: TsNode, def: RawDef): void {
    const type = field(node, 'type')
    if (type === null) return
    const isAuto = /\bauto\b/u.test(type.text)
    for (const decl of node.childrenForFieldName('declarator')) {
      if (decl === null || functionDeclarator(decl) !== null) continue
      const id = innermost(decl)
      if (id === null || def.locals.has(id.text)) continue
      const value = decl.type === 'init_declarator' ? field(decl, 'value') : null
      const local: LocalType = isAuto && value !== null ? { auto: this.toExpr(value) } : { type: this.typeTextAround(node, decl, id) }
      def.locals.set(id.text, local)
    }
  }

  private rangeLocal(node: TsNode, def: RawDef): void {
    const declarator = field(node, 'declarator')
    const right = field(node, 'right')
    const type = field(node, 'type')
    const id = innermost(declarator)
    if (id === null || right === null || def.locals.has(id.text)) return
    const declared = type === null || /\bauto\b/u.test(type.text) ? null : type.text
    def.locals.set(id.text, { elementOf: this.toExpr(right), declared })
  }

  private key(node: TsNode): string {
    return `${node.startIndex}:${node.endIndex}:${node.type}`
  }

  /** A call site from a call expression; null for casts, macro invocations and calls through expressions. */
  toCall(node: TsNode): RawCall | null {
    const key = this.key(node)
    if (this.callCache.has(key)) return this.callCache.get(key) ?? null
    this.callCache.set(key, null)
    const fnNode = field(node, 'function')
    const args = named(field(node, 'arguments')).map(arg => this.toExpr(arg))
    const line = node.startPosition.row + 1
    let call: RawCall | null = null
    if (fnNode !== null) {
      if (fnNode.type === 'field_expression') {
        const fieldNode = field(fnNode, 'field')
        const name = fieldNode === null ? null : splitName(fieldNode)
        const obj = field(fnNode, 'argument')
        const op = field(fnNode, 'operator')?.text ?? (fnNode.text.includes('->') ? '->' : '.')
        if (name !== null && obj !== null) {
          call = { form: 'member', name: name.name, qualifier: name.qualifier, receiver: this.toExpr(obj), arrow: op === '->', args, line, templateArgs: templateArgs(fieldNode) }
        }
      } else if (fnNode.type === 'identifier' || fnNode.type === 'qualified_identifier' || fnNode.type === 'template_function') {
        const split = splitName(fnNode)
        if (split !== null && !CASTS.has(split.name)) {
          const tail = fnNode.type === 'qualified_identifier' ? deepestName(fnNode) : fnNode
          call = {
            form: split.qualifier.length > 0 ? 'qualified' : 'plain', name: split.name, qualifier: split.qualifier, receiver: null, arrow: false,
            args, line, templateArgs: templateArgs(tail),
          }
        }
      }
    }
    this.callCache.set(key, call)
    return call
  }

  toExpr(node: TsNode | null, depth = 0): Expr {
    if (node === null || depth > 40) return { k: 'unknown' }
    switch (node.type) {
      case 'number_literal': {
        const t = node.text.toLowerCase()
        if (!t.startsWith('0x') && /[.e]/u.test(t)) return { k: 'lit', type: t.endsWith('f') ? 'float' : 'double' }
        return { k: 'lit', type: /l/u.test(t.replace(/^0x[0-9a-f]*/u, '')) ? 'long' : 'int' }
      }
      case 'string_literal': case 'raw_string_literal': case 'concatenated_string':
        return { k: 'lit', type: 'strlit' }
      case 'char_literal':
        return { k: 'lit', type: 'char' }
      case 'true': case 'false':
        return { k: 'lit', type: 'bool' }
      case 'null': case 'nullptr':
        return { k: 'lit', type: 'nullptr' }
      case 'identifier':
        return node.text === 'nullptr' ? { k: 'lit', type: 'nullptr' } : node.text === 'NULL' ? { k: 'lit', type: 'nullptr' } : { k: 'id', name: node.text }
      case 'this':
        return { k: 'this' }
      case 'field_expression': {
        const obj = field(node, 'argument')
        const name = splitName(field(node, 'field'))
        const op = field(node, 'operator')?.text ?? (node.text.includes('->') ? '->' : '.')
        if (obj === null || name === null) return { k: 'unknown' }
        return { k: 'field', obj: this.toExpr(obj, depth + 1), name: name.name, arrow: op === '->' }
      }
      case 'call_expression': {
        const fnNode = field(node, 'function')
        const split = fnNode !== null && fnNode.type !== 'field_expression' ? splitName(fnNode) : null
        if (split !== null && CASTS.has(split.name)) {
          const targs = templateArgs(fnNode)
          return targs.length > 0 ? { k: 'cast', type: targs[0]! } : { k: 'unknown' }
        }
        if (split !== null && split.qualifier.length === 0 && (this.macros.has(split.name) || STD_CONTROL_MACROS.has(split.name))) return { k: 'unknown' }
        const call = this.toCall(node)
        return call === null ? { k: 'unknown' } : { k: 'call', call }
      }
      case 'pointer_expression': {
        const op = field(node, 'operator')?.text ?? node.text.trim()[0]
        const arg = field(node, 'argument')
        return op === '*' ? { k: 'deref', e: this.toExpr(arg, depth + 1) } : { k: 'addr', e: this.toExpr(arg, depth + 1) }
      }
      case 'subscript_expression':
        return { k: 'sub', e: this.toExpr(field(node, 'argument') ?? named(node).at(0) ?? null, depth + 1) }
      case 'parenthesized_expression':
        return this.toExpr(named(node).at(0) ?? null, depth + 1)
      case 'cast_expression':
        return { k: 'cast', type: field(node, 'type')?.text ?? '' }
      case 'new_expression':
        return { k: 'new', type: field(node, 'type')?.text ?? '' }
      case 'compound_literal_expression':
        return { k: 'cast', type: field(node, 'type')?.text ?? '' }
      case 'initializer_list':
        return { k: 'init' }
      case 'binary_expression': {
        const op = field(node, 'operator')?.text ?? ''
        if (['==', '!=', '<', '>', '<=', '>=', '&&', '||', '<=>'].includes(op)) return { k: 'bool' }
        const left = this.toExpr(field(node, 'left'), depth + 1)
        if (op === '+') {
          const right = this.toExpr(field(node, 'right'), depth + 1)
          const stringy = (e: Expr): boolean => (e.k === 'lit' && e.type === 'strlit') || e.k === 'string'
          if (stringy(left) || stringy(right)) return { k: 'string' }
        }
        return left
      }
      case 'unary_expression': {
        const op = field(node, 'operator')?.text ?? ''
        return op === '!' ? { k: 'bool' } : this.toExpr(field(node, 'argument'), depth + 1)
      }
      case 'conditional_expression':
        return this.toExpr(field(node, 'consequence'), depth + 1)
      case 'assignment_expression':
        return this.toExpr(field(node, 'left'), depth + 1)
      case 'sizeof_expression': case 'alignof_expression':
        return { k: 'lit', type: 'int' }
      default:
        return { k: 'unknown' }
    }
  }
}

function deepestName(node: TsNode): TsNode | null {
  let current: TsNode | null = node
  for (let guard = 0; current !== null && current.type === 'qualified_identifier' && guard < 16; guard++) current = field(current, 'name')
  return current
}

function templateArgs(node: TsNode | null): string[] {
  if (node === null || (node.type !== 'template_function' && node.type !== 'template_method')) return []
  return named(field(node, 'arguments')).map(arg => arg.text)
}

function templateParamNames(list: TsNode): string[] {
  const out: string[] = []
  for (const param of named(list)) {
    if (param.type === 'type_parameter_declaration' || param.type === 'variadic_type_parameter_declaration') {
      const id = named(param).find(child => child.type === 'type_identifier')
      if (id !== undefined) out.push(id.text)
    } else if (param.type === 'optional_type_parameter_declaration') {
      const id = field(param, 'name')
      if (id !== null) out.push(id.text)
    } else if (param.type === 'parameter_declaration' || param.type === 'optional_parameter_declaration' || param.type === 'variadic_parameter_declaration') {
      const id = innermost(field(param, 'declarator'))
      if (id !== null) out.push(id.text)
    } else if (param.type === 'template_template_parameter_declaration') {
      const id = named(param).reverse().find(child => child.type === 'type_identifier')
      if (id !== undefined) out.push(id.text)
    }
  }
  return out
}

/** `class = decltype(&T::member)` requirements of a template parameter list. */
export function sfinaeRequirements(text: string): { param: string; member: string }[] {
  const out: { param: string; member: string }[] = []
  const re = /decltype\s*\(\s*&\s*([A-Za-z_]\w*)\s*::\s*([A-Za-z_]\w*)\s*\)/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) out.push({ param: m[1]!, member: m[2]! })
  return out
}

export type { RawDecl }
