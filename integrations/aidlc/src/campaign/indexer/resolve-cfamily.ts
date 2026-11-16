/**
 * Cross-file resolution for C and C++ (tier 2 and the outline tier): call sites to definitions.
 *
 * tree-sitter knows syntax, not types, so a call is resolved the way a reader would: by scope
 * (class members hide namespace functions), by arity (default arguments merged from the header
 * declaration), by the receiver's type (read through parameters, locals, `auto` from a call's
 * return type, fields, typedefs, smart pointers, containers and map pairs) and by argument
 * types (literals, typed names) with C++'s preference for an exact match over a conversion and
 * for a non-template over a template. A virtual call reaches the static target and every
 * override in a derived class. Whatever cannot be read keeps every remaining candidate, so the
 * graph over-approximates (ordering stays safe) and never silently drops an edge.
 */

import { isHeader, isTestPath } from '../lang.js'
import type { CallEdge, Definition, DefKind, External, TypeDef } from '../types.js'
import { basename, codeLines, sha256, stem } from '../util.js'
import type { Expr, FileFacts, RawCall, RawClass, RawDef } from './facts.js'
import { STD_CONTROL_MACROS, expandsToControlFlow } from './lexer.js'
import type { MacroDef } from './lexer.js'
import { MAPS, NUMERIC, SEQUENCES, SMART_POINTERS, STD_TYPES, STRINGS, parseType } from './typeref.js'
import type { TypeRef } from './typeref.js'

export const VARIADIC = 255

type Ty =
  | { t: 'class'; name: string; ptr: number }
  | { t: 'std'; ref: TypeRef; ptr: number }
  | { t: 'prim'; name: string; ptr: number }
  | { t: 'strlit' }
  | { t: 'nullptr' }
  | { t: 'tparam'; name: string }
  | { t: 'pair'; first: Ty; second: Ty }
  | { t: 'unknown' }
const UNKNOWN: Ty = { t: 'unknown' }

interface DefRec {
  raw: RawDef; facts: FileFacts; id: string; index: number
  container: string | null; path: string[]; min: number; max: number; kind: DefKind
}
interface ClassRec { raw: RawClass; facts: FileFacts }
interface TypeCtx { classes: string[]; tparams: Set<string>; file: string }
interface Resolution { candidates: DefRec[]; ctor: string | null; std: TypeRef | null; considered: number }

export interface CFamilyResult {
  definitions: Definition[]
  edges: CallEdge[]
  externals: External[]
  types: TypeDef[]
  pairs: { header: string; source: string }[]
  overApproximate: number
}

/** Resolve every C and C++ file of one index together. */
export function resolveCFamily(files: readonly FileFacts[]): CFamilyResult {
  return new Resolver(files).run()
}

class Resolver {
  private readonly classes = new Map<string, ClassRec[]>()
  private readonly methods = new Map<string, Map<string, DefRec[]>>()
  private readonly free = new Map<string, DefRec[]>()
  private readonly derived = new Map<string, Set<string>>()
  private readonly defs: DefRec[] = []
  private readonly macros = new Map<string, MacroDef>()
  private readonly memo = new WeakMap<RawCall, Resolution>()
  private readonly typing = new Set<Expr>()
  private overApproximate = 0

  constructor(private readonly files: readonly FileFacts[]) {}

  run(): CFamilyResult {
    for (const facts of this.files) {
      for (const macro of facts.macros) if (!this.macros.has(macro.name)) this.macros.set(macro.name, macro)
      for (const cls of facts.classes) {
        const list = this.classes.get(cls.name) ?? []
        list.push({ raw: cls, facts })
        this.classes.set(cls.name, list)
      }
    }
    this.buildHierarchy()
    // definitions, arity merged with declarations
    const declMin = new Map<string, number>()
    for (const facts of this.files) {
      for (const decl of facts.decls) {
        const key = `${[...decl.scope, ...decl.qualifier, decl.name].join('::')}/${decl.params.filter(p => !p.variadic).length}`
        const min = decl.params.filter(p => !p.hasDefault && !p.variadic).length
        declMin.set(key, Math.min(declMin.get(key) ?? min, min))
      }
    }
    const ids = new Set<string>()
    for (const facts of this.files) {
      facts.defs.forEach((raw, index) => {
        const container = raw.container !== null && this.isClass(raw.container) ? raw.container : null
        const path = [...raw.scope, ...raw.qualifier, raw.name]
        const fixed = raw.params.filter(p => !p.variadic).length
        let min = raw.params.filter(p => !p.hasDefault && !p.variadic).length
        const merged = declMin.get(`${path.join('::')}/${fixed}`)
        if (merged !== undefined) min = Math.min(min, merged)
        const max = raw.params.some(p => p.variadic) ? VARIADIC : fixed
        let kind = raw.kind
        if (container === null && (kind === 'method' || kind === 'constructor')) kind = 'function'
        let id = `${facts.file}#${raw.start}:${raw.name}`
        for (let n = 2; ids.has(id); n++) id = `${facts.file}#${raw.start}:${raw.name}~${n}`
        ids.add(id)
        const rec: DefRec = { raw, facts, id, index, container, path, min, max, kind }
        this.defs.push(rec)
        if (container !== null) {
          const byName = this.methods.get(container) ?? new Map<string, DefRec[]>()
          const list = byName.get(raw.name) ?? []
          list.push(rec)
          byName.set(raw.name, list)
          this.methods.set(container, byName)
        } else {
          const list = this.free.get(raw.name) ?? []
          list.push(rec)
          this.free.set(raw.name, list)
        }
      })
    }
    const edges: CallEdge[] = []
    const seen = new Set<string>()
    for (const rec of this.defs) {
      for (const call of rec.raw.calls) {
        const res = this.resolve(call, rec)
        if (res.candidates.length > 1) this.overApproximate++
        for (const target of res.candidates) {
          const key = `${rec.id}\u0000${target.id}`
          if (seen.has(key)) continue
          seen.add(key)
          edges.push({ from: rec.id, to: target.id, line: call.line, candidates: res.candidates.length })
        }
      }
    }
    return {
      definitions: this.defs.map(rec => this.definition(rec)),
      edges,
      externals: this.externals(),
      types: this.types(),
      pairs: this.pairs(),
      overApproximate: this.overApproximate,
    }
  }

  private isClass(name: string): boolean {
    return (this.classes.get(name) ?? []).some(c => c.raw.kind !== 'enum')
  }

  private buildHierarchy(): void {
    const direct = new Map<string, Set<string>>()
    for (const [name, recs] of this.classes) {
      for (const rec of recs) for (const base of rec.raw.bases) {
        const set = direct.get(base) ?? new Set<string>()
        set.add(name)
        direct.set(base, set)
      }
    }
    for (const base of direct.keys()) {
      const out = new Set<string>()
      const queue = [...(direct.get(base) ?? [])]
      while (queue.length > 0) {
        const next = queue.pop()!
        if (out.has(next) || next === base) continue
        out.add(next)
        for (const more of direct.get(next) ?? []) queue.push(more)
      }
      this.derived.set(base, out)
    }
  }

  /** Bases of a class, nearest first (breadth first, cycles ignored). */
  private basesOf(name: string): string[] {
    const out: string[] = []
    const queue = [name]
    const seen = new Set([name])
    while (queue.length > 0) {
      const next = queue.shift()!
      for (const rec of this.classes.get(next) ?? []) for (const base of rec.raw.bases) {
        if (seen.has(base)) continue
        seen.add(base)
        out.push(base)
        queue.push(base)
      }
    }
    return out
  }

  private classRec(name: string, file: string): ClassRec | null {
    const list = this.classes.get(name)
    if (list === undefined || list.length === 0) return null
    return list.find(c => c.facts.file === file) ?? list.find(c => c.raw.parent === null) ?? list[0]!
  }

  // ---------------------------------------------------------------- types

  private ctxOfDef(rec: DefRec): TypeCtx {
    const classes = rec.container === null ? [] : [rec.container, ...this.basesOf(rec.container)]
    return { classes, tparams: new Set(rec.raw.templateParams), file: rec.facts.file }
  }

  private ctxOfClass(name: string, file: string): TypeCtx {
    const rec = this.classRec(name, file)
    return { classes: [name, ...this.basesOf(name)], tparams: new Set(rec?.raw.templateParams ?? []), file: rec?.facts.file ?? file }
  }

  private toTy(ref: TypeRef | null, ctx: TypeCtx, depth = 0): Ty {
    if (ref === null || depth > 6 || ref.name === 'auto') return UNKNOWN
    // typedefs and aliases: a qualifying class, the classes in context, then namespace aliases
    const alias = this.aliasOf(ref, ctx)
    if (alias !== null) {
      const target = parseType(alias.text)
      if (target !== null) return this.toTy({ ...target, ptr: target.ptr + ref.ptr }, alias.ctx, depth + 1)
    }
    if (ref.qual.length === 0 && ctx.tparams.has(ref.name)) return { t: 'tparam', name: ref.name }
    if (ref.qual[0] !== 'std' && this.classes.has(ref.name)) return { t: 'class', name: ref.name, ptr: ref.ptr }
    if (NUMERIC.has(ref.name) || ref.name === 'void') return { t: 'prim', name: ref.name, ptr: ref.ptr }
    if (ref.name === 'nullptr_t') return ref.ptr === 0 ? { t: 'nullptr' } : UNKNOWN
    if (ref.qual[0] === 'std' || STD_TYPES.has(ref.name)) return { t: 'std', ref, ptr: ref.ptr }
    return UNKNOWN
  }

  private aliasOf(ref: TypeRef, ctx: TypeCtx): { text: string; ctx: TypeCtx } | null {
    const qualClass = ref.qual.at(-1)
    if (qualClass !== undefined) {
      for (const owner of [qualClass, ...this.basesOf(qualClass)]) {
        for (const rec of this.classes.get(owner) ?? []) {
          const text = rec.raw.typedefs.get(ref.name)
          if (text !== undefined) return { text, ctx: this.ctxOfClass(owner, rec.facts.file) }
        }
      }
      if (qualClass !== 'std') {
        const ns = this.namespaceAlias(ref.name, ctx.file)
        if (ns !== null && !this.classes.has(qualClass)) return ns
      }
      return null
    }
    for (const owner of ctx.classes) {
      for (const rec of this.classes.get(owner) ?? []) {
        const text = rec.raw.typedefs.get(ref.name)
        if (text !== undefined) return { text, ctx: this.ctxOfClass(owner, rec.facts.file) }
      }
    }
    if (this.classes.has(ref.name) || ctx.tparams.has(ref.name)) return null
    return this.namespaceAlias(ref.name, ctx.file)
  }

  private namespaceAlias(name: string, file: string): { text: string; ctx: TypeCtx } | null {
    const own = this.files.find(f => f.file === file)?.aliases.get(name)
    if (own !== undefined) return { text: own, ctx: { classes: [], tparams: new Set(), file } }
    for (const facts of this.files) {
      const text = facts.aliases.get(name)
      if (text !== undefined) return { text, ctx: { classes: [], tparams: new Set(), file: facts.file } }
    }
    return null
  }

  private pointee(ty: Ty, ctx: TypeCtx): Ty {
    if (ty.t === 'class' || ty.t === 'prim') return ty.ptr > 0 ? { ...ty, ptr: ty.ptr - 1 } : ty.t === 'class' ? ty : UNKNOWN
    if (ty.t === 'std') {
      if (ty.ptr > 0) return { ...ty, ptr: ty.ptr - 1 }
      if (SMART_POINTERS.has(ty.ref.name)) return this.toTy(ty.ref.args[0] ?? null, ctx)
      return UNKNOWN
    }
    if (ty.t === 'strlit') return { t: 'prim', name: 'char', ptr: 0 }
    return UNKNOWN
  }

  private element(ty: Ty, ctx: TypeCtx): Ty {
    if (ty.t === 'class') return ty.ptr > 0 ? { ...ty, ptr: ty.ptr - 1 } : this.methodReturn(ty.name, 'operator[]', ctx.file)
    if (ty.t === 'prim') return ty.ptr > 0 ? { ...ty, ptr: ty.ptr - 1 } : UNKNOWN
    if (ty.t === 'strlit') return { t: 'prim', name: 'char', ptr: 0 }
    if (ty.t !== 'std') return UNKNOWN
    if (ty.ptr > 0) return { ...ty, ptr: ty.ptr - 1 }
    const name = ty.ref.name
    if (STRINGS.has(name)) return { t: 'prim', name: 'char', ptr: 0 }
    if (SEQUENCES.has(name)) return this.toTy(ty.ref.args[0] ?? null, ctx)
    if (MAPS.has(name)) return { t: 'pair', first: this.toTy(ty.ref.args[0] ?? null, ctx), second: this.toTy(ty.ref.args[1] ?? null, ctx) }
    return UNKNOWN
  }

  private fieldOf(ty: Ty, name: string, ctx: TypeCtx): Ty {
    if (ty.t === 'pair') return name === 'first' ? ty.first : name === 'second' ? ty.second : UNKNOWN
    if (ty.t === 'std' && ty.ref.name === 'pair') return this.toTy(ty.ref.args[name === 'first' ? 0 : 1] ?? null, ctx)
    if (ty.t !== 'class') return UNKNOWN
    for (const owner of [ty.name, ...this.basesOf(ty.name)]) {
      for (const rec of this.classes.get(owner) ?? []) {
        const text = rec.raw.fields.get(name)
        if (text !== undefined) return this.toTy(parseType(text), this.ctxOfClass(owner, rec.facts.file))
      }
    }
    return UNKNOWN
  }

  /** The common return type of a class's methods of one name (e.g. `operator[]`), else unknown. */
  private methodReturn(cls: string, name: string, file: string): Ty {
    for (const owner of [cls, ...this.basesOf(cls)]) {
      const list = this.methods.get(owner)?.get(name)
      if (list === undefined || list.length === 0) continue
      const types = list.map(rec => this.toTy(parseType(rec.raw.returnType), this.ctxOfDef(rec)))
      return sameTy(types) ?? UNKNOWN
    }
    void file
    return UNKNOWN
  }

  private typeOf(expr: Expr, rec: DefRec, depth = 0): Ty {
    if (depth > 24 || this.typing.has(expr)) return UNKNOWN
    this.typing.add(expr)
    try {
      return this.typeOfInner(expr, rec, depth)
    } finally {
      this.typing.delete(expr)
    }
  }

  private typeOfInner(expr: Expr, rec: DefRec, depth: number): Ty {
    const ctx = this.ctxOfDef(rec)
    switch (expr.k) {
      case 'lit':
        if (expr.type === 'strlit') return { t: 'strlit' }
        if (expr.type === 'nullptr') return { t: 'nullptr' }
        return { t: 'prim', name: expr.type, ptr: 0 }
      case 'string': return { t: 'std', ref: { name: 'string', qual: ['std'], args: [], ptr: 0, ref: false, konst: false }, ptr: 0 }
      case 'bool': return { t: 'prim', name: 'bool', ptr: 0 }
      case 'this': return rec.container === null ? UNKNOWN : { t: 'class', name: rec.container, ptr: 1 }
      case 'id': {
        const local = rec.raw.locals.get(expr.name)
        if (local !== undefined) {
          if ('type' in local) return this.toTy(parseType(local.type), ctx)
          if ('auto' in local) return this.typeOf(local.auto, rec, depth + 1)
          if (local.declared !== null) return this.toTy(parseType(local.declared), ctx)
          return this.element(this.typeOf(local.elementOf, rec, depth + 1), ctx)
        }
        if (rec.container !== null) {
          const own = this.fieldOf({ t: 'class', name: rec.container, ptr: 0 }, expr.name, ctx)
          if (own.t !== 'unknown') return own
        }
        const global = rec.facts.globals.get(expr.name) ?? this.files.map(f => f.globals.get(expr.name)).find(t => t !== undefined)
        return global === undefined ? UNKNOWN : this.toTy(parseType(global), { classes: [], tparams: new Set(), file: rec.facts.file })
      }
      case 'field': {
        const base = this.typeOf(expr.obj, rec, depth + 1)
        const target = expr.arrow ? this.pointee(base, ctx) : base.t === 'class' && base.ptr > 0 ? { ...base, ptr: 0 } : base
        return this.fieldOf(target, expr.name, ctx)
      }
      case 'call': return this.typeOfCall(expr.call, rec, depth)
      case 'deref': return this.pointee(this.typeOf(expr.e, rec, depth + 1), ctx)
      case 'addr': {
        const inner = this.typeOf(expr.e, rec, depth + 1)
        return inner.t === 'class' || inner.t === 'prim' || inner.t === 'std' ? { ...inner, ptr: inner.ptr + 1 } : UNKNOWN
      }
      case 'sub': return this.element(this.typeOf(expr.e, rec, depth + 1), ctx)
      case 'cast': return this.toTy(parseType(expr.type), ctx)
      case 'new': {
        const ty = this.toTy(parseType(expr.type), ctx)
        return ty.t === 'class' || ty.t === 'prim' || ty.t === 'std' ? { ...ty, ptr: ty.ptr + 1 } : UNKNOWN
      }
      default: return UNKNOWN
    }
  }

  private typeOfCall(call: RawCall, rec: DefRec, depth: number): Ty {
    const ctx = this.ctxOfDef(rec)
    const stdName = (call.form === 'qualified' && call.qualifier[0] === 'std') || (call.form === 'plain' && this.fromStd(call.name, rec.facts))
    if (stdName && (call.name === 'move' || call.name === 'forward')) return call.args[0] === undefined ? UNKNOWN : this.typeOf(call.args[0], rec, depth + 1)
    const res = this.resolve(call, rec)
    if (res.ctor !== null) return { t: 'class', name: res.ctor, ptr: 0 }
    if (res.std !== null) return this.toTy(res.std, ctx)
    if (res.candidates.length === 0) return UNKNOWN
    return sameTy(res.candidates.map(c => this.toTy(parseType(c.raw.returnType), this.ctxOfDef(c)))) ?? UNKNOWN
  }

  /** A plain name brought in from `std` by a using-declaration (in the file or a corpus header it includes). */
  private fromStd(name: string, facts: FileFacts): boolean {
    if (facts.usingDecls.get(name) === 'std') return true
    for (const include of facts.includes) {
      const header = this.files.find(f => f.file === include || f.file.endsWith(`/${include}`) || basename(f.file) === basename(include))
      if (header !== undefined && header !== facts && header.usingDecls.get(name) === 'std') return true
    }
    return false
  }

  // ---------------------------------------------------------------- calls

  private resolve(call: RawCall, rec: DefRec): Resolution {
    const cached = this.memo.get(call)
    if (cached !== undefined) return cached
    const placeholder: Resolution = { candidates: [], ctor: null, std: null, considered: 0 }
    this.memo.set(call, placeholder)
    const res = this.resolveInner(call, rec)
    this.memo.set(call, res)
    return res
  }

  private resolveInner(call: RawCall, rec: DefRec): Resolution {
    const none = (std: TypeRef | null = null): Resolution => ({ candidates: [], ctor: null, std, considered: 0 })
    const ctx = this.ctxOfDef(rec)
    if (call.form === 'member') {
      let base = this.typeOf(call.receiver ?? { k: 'unknown' }, rec)
      if (call.arrow) base = this.pointee(base, ctx)
      if (base.t === 'class') return this.pick(this.virtualTargets(base.name, call.name), call, rec, null)
      if (base.t === 'std' || base.t === 'prim' || base.t === 'pair' || base.t === 'strlit' || base.t === 'nullptr') return none()
      return this.pick(this.allMethods(call.name), call, rec, null)
    }
    if (call.form === 'qualified') {
      const owner = call.qualifier.at(-1)!
      if (call.qualifier[0] === 'std') {
        return STD_TYPES.has(call.name) ? none({ name: call.name, qual: ['std'], args: [], ptr: 0, ref: false, konst: false }) : none()
      }
      if (this.isClass(owner)) {
        if (call.name === owner) return this.pick(this.ctors(owner), call, rec, owner)
        const own = this.memberLookup(owner, call.name)
        if (own.length > 0) return this.pick(own, call, rec, null)
        if (this.isClass(call.name)) return this.pick(this.ctors(call.name), call, rec, call.name)
        return none()
      }
      const nested = this.isClass(call.name) ? call.name : null
      if (nested !== null) return this.pick(this.ctors(nested), call, rec, nested)
      const list = (this.free.get(call.name) ?? []).filter(d => d.path.slice(0, -1).join('::').endsWith(call.qualifier.join('::')))
      return this.pick(list.length > 0 ? list : this.free.get(call.name) ?? [], call, rec, null)
    }
    // plain name: class members hide namespace functions
    if (rec.container !== null) {
      const own = this.memberLookup(rec.container, call.name)
      if (own.length > 0) return this.pick(own, call, rec, call.name === rec.container ? rec.container : null)
    }
    if (this.isClass(call.name)) return this.pick(this.ctors(call.name), call, rec, call.name)
    if (this.fromStd(call.name, rec.facts)) {
      return STD_TYPES.has(call.name) ? none({ name: call.name, qual: ['std'], args: [], ptr: 0, ref: false, konst: false }) : none()
    }
    if (STD_TYPES.has(call.name) && !this.free.has(call.name)) return none({ name: call.name, qual: ['std'], args: [], ptr: 0, ref: false, konst: false })
    const all = this.free.get(call.name) ?? []
    const scope = rec.path.slice(0, -1).filter(s => !this.isClass(s))
    const visible = all.filter(d => {
      const ns = d.path.slice(0, -1)
      if (ns.includes('(anonymous)') && d.facts !== rec.facts) return false
      return ns.every((part, i) => scope[i] === part)
    })
    return this.pick(visible.length > 0 ? visible : all, call, rec, null)
  }

  private ctors(cls: string): DefRec[] {
    return (this.methods.get(cls)?.get(cls) ?? []).filter(d => d.kind === 'constructor')
  }

  /** Methods of a name in a class, else in its nearest base that has one. */
  private memberLookup(cls: string, name: string): DefRec[] {
    const own = this.methods.get(cls)?.get(name)
    if (own !== undefined && own.length > 0) return own
    for (const base of this.basesOf(cls)) {
      const found = this.methods.get(base)?.get(name)
      if (found !== undefined && found.length > 0) return found
    }
    return []
  }

  /** The static target (own or inherited) plus every override in a derived class. */
  private virtualTargets(cls: string, name: string): DefRec[] {
    const out = [...this.memberLookup(cls, name)]
    for (const sub of this.derived.get(cls) ?? []) for (const rec of this.methods.get(sub)?.get(name) ?? []) if (!out.includes(rec)) out.push(rec)
    return out
  }

  private allMethods(name: string): DefRec[] {
    const out: DefRec[] = []
    for (const byName of this.methods.values()) for (const rec of byName.get(name) ?? []) out.push(rec)
    return out
  }

  /** Arity and argument types; the best-scoring set wins (exact > template > conversion). */
  private pick(list: DefRec[], call: RawCall, rec: DefRec, ctor: string | null): Resolution {
    const n = call.args.length
    const viable = list.filter(d => n >= d.min && n <= d.max)
    if (viable.length <= 1) return { candidates: viable, ctor, std: null, considered: list.length }
    const argTypes = call.args.map(arg => this.typeOf(arg, rec))
    let best = -1
    let chosen: DefRec[] = []
    for (const cand of viable) {
      let total = 0
      let ok = true
      for (let i = 0; i < n; i++) {
        const param = cand.raw.params[i]
        const s = param === undefined ? 1 : this.argScore(argTypes[i]!, param.type, cand)
        if (s === 0) { ok = false; break }
        total += s
      }
      if (!ok) continue
      if (total > best) { best = total; chosen = [cand] }
      else if (total === best) chosen.push(cand)
    }
    // No overload accepted the argument types as read (an enum to int, a conversion operator, a
    // pointer-depth or reference the reader got wrong): keep every arity-viable candidate rather
    // than drop the call. More than one candidate, so run() counts it as over-approximate.
    if (chosen.length === 0) chosen = viable
    return { candidates: chosen, ctor, std: null, considered: list.length }
  }

  private argScore(a: Ty, paramText: string, cand: DefRec): number {
    const p = parseType(paramText)
    if (p === null) return 1
    if (p.qual.length === 0 && cand.raw.templateParams.includes(p.name)) {
      for (const req of cand.raw.requires) {
        if (req.param !== p.name) continue
        if (a.t === 'class' && !this.hasMember(a.name, req.member)) return 0
        if (a.t === 'std' || a.t === 'prim' || a.t === 'strlit' || a.t === 'nullptr' || a.t === 'pair') return 0
      }
      return 2
    }
    const pt = this.toTy(p, this.ctxOfDef(cand))
    if (a.t === 'unknown' || a.t === 'tparam' || pt.t === 'unknown' || pt.t === 'tparam' || pt.t === 'pair') return 1
    if (pt.t === 'class') {
      if (a.t === 'class') {
        if (a.ptr !== pt.ptr) return 0
        if (a.name === pt.name) return 3
        if (this.basesOf(a.name).includes(pt.name)) return 2
        return pt.ptr === 0 && this.ctors(pt.name).length > 0 ? 1 : 0
      }
      if (pt.ptr > 0) return a.t === 'nullptr' ? 1 : 0
      return this.convertible(a, pt.name) ? 1 : 0
    }
    if (pt.t === 'prim') {
      if (a.t === 'prim') {
        if (a.ptr !== pt.ptr) return 0
        if (a.name === pt.name) return 3
        return pt.ptr === 0 && NUMERIC.has(a.name) && NUMERIC.has(pt.name) ? 1 : 0
      }
      if (a.t === 'strlit') return pt.name === 'char' && pt.ptr === 1 ? 3 : pt.name === 'bool' && pt.ptr === 0 ? 1 : 0
      if (a.t === 'nullptr') return pt.ptr > 0 ? 1 : 0
      if (a.t === 'class') return a.ptr > 0 && pt.name === 'bool' && pt.ptr === 0 ? 1 : 0
      return 0
    }
    if (pt.t === 'nullptr') return a.t === 'nullptr' ? 3 : 0
    if (pt.t === 'strlit') return a.t === 'strlit' ? 3 : 0
    // standard library parameter
    if (pt.ref.name === 'function') return 1
    if (a.t === 'std') {
      if (a.ptr !== pt.ptr) return 0
      if (a.ref.name === pt.ref.name) return this.argsAgree(a.ref, pt.ref, cand) ? 3 : 0
      return STRINGS.has(a.ref.name) && STRINGS.has(pt.ref.name) ? 1 : 0
    }
    if (a.t === 'strlit') return STRINGS.has(pt.ref.name) && pt.ptr === 0 ? 1 : 0
    if (a.t === 'nullptr') return SMART_POINTERS.has(pt.ref.name) ? 1 : 0
    return 0
  }

  /** Template arguments of two standard types agree unless both are known and differ. */
  private argsAgree(a: TypeRef, p: TypeRef, cand: DefRec): boolean {
    const ctx = this.ctxOfDef(cand)
    const n = Math.min(a.args.length, p.args.length)
    for (let i = 0; i < n; i++) {
      const x = this.toTy(a.args[i]!, ctx)
      const y = this.toTy(p.args[i]!, ctx)
      if (x.t === 'unknown' || y.t === 'unknown' || x.t === 'tparam' || y.t === 'tparam') continue
      if (x.t !== y.t) return false
      if (x.t === 'class' && y.t === 'class' && x.name !== y.name) return false
      if (x.t === 'std' && y.t === 'std' && x.ref.name !== y.ref.name && !(STRINGS.has(x.ref.name) && STRINGS.has(y.ref.name))) return false
      if (x.t === 'prim' && y.t === 'prim' && x.name !== y.name) return false
    }
    return true
  }

  /** A value converts to a class through a non-template constructor taking one compatible argument. */
  private convertible(a: Ty, cls: string): boolean {
    for (const ctor of this.ctors(cls)) {
      if (ctor.min > 1 || ctor.max < 1) continue
      const param = ctor.raw.params[0]
      if (param === undefined) continue
      const p = parseType(param.type)
      if (p === null || ctor.raw.templateParams.includes(p.name)) continue
      const pt = this.toTy(p, this.ctxOfDef(ctor))
      if (pt.t === 'class') continue
      if (pt.t === 'prim' && a.t === 'prim' && pt.ptr === a.ptr && (pt.ptr > 0 ? pt.name === a.name : NUMERIC.has(a.name))) return true
      if (pt.t === 'prim' && a.t === 'strlit' && pt.ptr === 1 && pt.name === 'char') return true
      if (pt.t === 'std' && a.t === 'std' && pt.ref.name === a.ref.name) return true
      if (pt.t === 'std' && a.t === 'strlit' && STRINGS.has(pt.ref.name)) return true
      if (pt.t === 'nullptr' && a.t === 'nullptr') return true
    }
    return false
  }

  private hasMember(cls: string, member: string): boolean {
    for (const owner of [cls, ...this.basesOf(cls)]) {
      if ((this.methods.get(owner)?.get(member)?.length ?? 0) > 0) return true
      for (const rec of this.classes.get(owner) ?? []) if (rec.raw.fields.has(member)) return true
    }
    return false
  }

  // ---------------------------------------------------------------- output

  private definition(rec: DefRec): Definition {
    const raw = rec.raw
    const parent = raw.parent === null ? null : this.defs.find(d => d.facts === rec.facts && d.index === raw.parent)?.id ?? null
    const macroHeavy = raw.macroCalls.some(name => {
      if (STD_CONTROL_MACROS.has(name)) return true
      const macro = this.macros.get(name)
      return macro !== undefined && (expandsToControlFlow(macro) || (macro.body.length > 0 && this.macroCallsControl(macro, 0)))
    })
    return {
      id: rec.id, lang: rec.facts.lang, name: raw.name, qualified: rec.path.join('::'), container: rec.container, kind: rec.kind,
      file: rec.facts.file, start: raw.start, end: raw.end, startIndex: raw.startIndex, endIndex: raw.endIndex,
      arity: [rec.min, rec.max], signature: raw.signature, returnType: raw.returnType, template: raw.template,
      macroDefined: raw.macroDefined, macroHeavy, parent, test: isTestPath(rec.facts.file),
      metrics: { loc: codeLines(raw.text), cyclo: raw.cyclo, macros: raw.macroCalls.length, unsafe: raw.unsafe },
      hash: sha256(raw.text),
    }
  }

  /** A macro whose expansion invokes another macro that is control flow. */
  private macroCallsControl(macro: MacroDef, depth: number): boolean {
    if (depth > 4) return false
    for (const m of macro.body.matchAll(/\b([A-Za-z_]\w*)\s*\(/gu)) {
      const name = m[1]!
      if (STD_CONTROL_MACROS.has(name)) return true
      const inner = this.macros.get(name)
      if (inner !== undefined && inner !== macro && (expandsToControlFlow(inner) || this.macroCallsControl(inner, depth + 1))) return true
    }
    return false
  }

  private externals(): External[] {
    const defined = new Set(this.defs.map(d => d.path.join('::')))
    const out: External[] = []
    const seen = new Set<string>()
    for (const facts of this.files) {
      for (const decl of facts.decls) {
        if (decl.pure) continue
        const path = [...decl.scope, ...decl.qualifier, decl.name].join('::')
        if (defined.has(path) || seen.has(path)) continue
        seen.add(path)
        out.push({ name: decl.name, qualified: path, file: facts.file, line: decl.line })
      }
    }
    return out
  }

  private types(): TypeDef[] {
    const out: TypeDef[] = []
    for (const [name, recs] of this.classes) for (const rec of recs) {
      out.push({ name, qualified: [...rec.raw.scope, name].join('::'), kind: rec.raw.kind, file: rec.facts.file, start: rec.raw.start, end: rec.raw.end })
    }
    return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start))
  }

  /** Headers paired with the source that includes them and defines what they declare. */
  private pairs(): { header: string; source: string }[] {
    const out: { header: string; source: string }[] = []
    const defined = new Map<string, Set<string>>() // source file -> paths it defines
    for (const rec of this.defs) {
      const set = defined.get(rec.facts.file) ?? new Set<string>()
      set.add(rec.path.join('::'))
      defined.set(rec.facts.file, set)
    }
    for (const header of this.files.filter(f => isHeader(f.file))) {
      const declared = new Set(header.decls.map(d => [...d.scope, ...d.qualifier, d.name].join('::')))
      let best: { file: string; score: number } | null = null
      for (const source of this.files) {
        if (source === header || isHeader(source.file)) continue
        const includes = source.includes.some(inc => inc === header.file || header.file.endsWith(`/${inc}`) || basename(inc) === basename(header.file))
        const sameStem = stem(source.file) === stem(header.file)
        let shared = 0
        for (const path of defined.get(source.file) ?? []) if (declared.has(path)) shared++
        if (!includes && !sameStem && shared === 0) continue
        const score = shared * 10 + (includes ? 5 : 0) + (sameStem ? 3 : 0)
        if (shared === 0 && !sameStem) continue
        if (best === null || score > best.score) best = { file: source.file, score }
      }
      if (best !== null) out.push({ header: header.file, source: best.file })
    }
    return out
  }
}

function tyKey(ty: Ty): string {
  switch (ty.t) {
    case 'class': return `c:${ty.name}:${ty.ptr}`
    case 'std': return `s:${ty.ref.name}:${ty.ptr}`
    case 'prim': return `p:${ty.name}:${ty.ptr}`
    case 'tparam': return `t:${ty.name}`
    case 'pair': return `pair:${tyKey(ty.first)}:${tyKey(ty.second)}`
    default: return ty.t
  }
}

function sameTy(types: Ty[]): Ty | null {
  if (types.length === 0) return null
  const first = types[0]!
  if (first.t === 'unknown') return null
  const key = tyKey(first)
  return types.every(t => tyKey(t) === key) ? first : null
}
