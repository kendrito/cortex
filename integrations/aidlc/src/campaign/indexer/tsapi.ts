/**
 * TypeScript and JavaScript through the TypeScript compiler API (tier 4, exact): used when the
 * `typescript` package resolves at run time (it is in the tree as a development dependency; a
 * packed install may not have it, and then the outline scanner is used). The program is built
 * over the given texts in memory with no default library, so nothing is read from disk and calls
 * into the platform simply resolve to nothing. Calls are resolved by the checker: a call's
 * resolved signature names its declaration; an overload signature maps to its implementation; a
 * call through an interface method reaches every class method that implements it.
 */

import type * as TS from 'typescript'
import { isTestPath } from '../lang.js'
import type { CallEdge, Definition, DefKind, Lang, SourceFile, TypeDef } from '../types.js'
import { codeLines, pushTo, sha256 } from '../util.js'

export type TypeScriptApi = typeof TS
const VARIADIC = 255

let cached: Promise<TypeScriptApi | null> | null = null

/** The `typescript` module when resolvable, else null (never throws). */
export function loadTypeScript(): Promise<TypeScriptApi | null> {
  if (cached === null) {
    const name = 'typescript'
    cached = import(name)
      .then((mod: { default?: TypeScriptApi } & Partial<TypeScriptApi>) => (mod.createProgram !== undefined ? (mod as TypeScriptApi) : mod.default ?? null))
      .catch(() => null)
  }
  return cached
}

/** `includes`: per file, every module specifier as written (imports, re-exports, `require`, `import()`), from `ts.preProcessFile`. */
export interface TsApiResult { definitions: Definition[]; edges: CallEdge[]; types: TypeDef[]; overApproximate: number; includes: Map<string, string[]> }

/** The module specifiers of one file as written, in first-seen order (no file is read). */
export function tsSpecifiers(ts: TypeScriptApi, text: string): string[] {
  if (typeof ts.preProcessFile !== 'function') return []
  return [...new Set(ts.preProcessFile(text, true, true).importedFiles.map(r => r.fileName))]
}

type DefNode = TS.FunctionDeclaration | TS.MethodDeclaration | TS.ConstructorDeclaration | TS.GetAccessorDeclaration | TS.SetAccessorDeclaration | TS.ArrowFunction | TS.FunctionExpression

export function indexWithTypeScript(ts: TypeScriptApi, files: readonly SourceFile[]): TsApiResult {
  const byName = new Map<string, SourceFile>()
  for (const f of files) byName.set(`/${f.path}`, f)
  const sources = new Map<string, TS.SourceFile>()
  const options: TS.CompilerOptions = {
    allowJs: true, checkJs: false, noLib: true, noEmit: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve, allowImportingTsExtensions: true, resolveJsonModule: false,
  }
  const host: TS.CompilerHost = {
    getSourceFile: (name, version) => {
      const hit = sources.get(name)
      if (hit !== undefined) return hit
      const file = byName.get(name)
      if (file === undefined) return undefined
      const sf = ts.createSourceFile(name, file.text, version, true, scriptKind(ts, name))
      sources.set(name, sf)
      return sf
    },
    getDefaultLibFileName: () => '/__no_lib__.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '/',
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: name => byName.has(name),
    readFile: name => byName.get(name)?.text,
    directoryExists: dir => [...byName.keys()].some(k => k.startsWith(dir.endsWith('/') ? dir : `${dir}/`)),
    getDirectories: () => [],
  }
  const program = ts.createProgram([...byName.keys()], options, host)
  const checker = program.getTypeChecker()

  interface Rec { node: DefNode; anchor: TS.Node; file: SourceFile; sf: TS.SourceFile; id: string; name: string; container: string | null; kind: DefKind; parent: Rec | null }
  const recs: Rec[] = []
  const byNode = new Map<TS.Node, Rec>()
  const ids = new Set<string>()
  const types: TypeDef[] = []
  const implementsOf = new Map<string, string[]>() // interface -> classes
  const classMethods = new Map<string, Map<string, Rec[]>>()

  const lineOf = (sf: TS.SourceFile, pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1
  const defName = (node: TS.Node): { name: string; container: string | null; anchor: TS.Node; kind: DefKind } | null => {
    const cls = (n: TS.Node): string | null => (ts.isClassLike(n.parent) && n.parent.name !== undefined ? n.parent.name.text : ts.isClassLike(n.parent) ? '(anonymous)' : null)
    if (ts.isFunctionDeclaration(node) && node.body !== undefined && node.name !== undefined) return { name: node.name.text, container: null, anchor: node, kind: 'function' }
    if (ts.isMethodDeclaration(node) && node.body !== undefined) return { name: node.name.getText(), container: cls(node), anchor: node, kind: cls(node) === null ? 'function' : 'method' }
    if (ts.isConstructorDeclaration(node) && node.body !== undefined) return { name: 'constructor', container: cls(node), anchor: node, kind: 'constructor' }
    if ((ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.body !== undefined) return { name: node.name.getText(), container: cls(node), anchor: node, kind: 'method' }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const p = node.parent
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && p.initializer === node) {
        const list = p.parent
        const stmt = ts.isVariableDeclarationList(list) && ts.isVariableStatement(list.parent) && list.declarations.length === 1 ? list.parent : p
        return { name: p.name.text, container: null, anchor: stmt, kind: 'function' }
      }
      if (ts.isPropertyDeclaration(p) && p.initializer === node) return { name: p.name.getText(), container: cls(p), anchor: p, kind: 'method' }
    }
    return null
  }

  for (const file of files) {
    const sf = program.getSourceFile(`/${file.path}`)
    if (sf === undefined) continue
    const visit = (node: TS.Node, parent: Rec | null): void => {
      let current = parent
      const info = defName(node)
      if (info !== null) {
        const start = info.anchor.getStart(sf)
        const startLine = lineOf(sf, start)
        let id = `${file.path}#${startLine}:${info.name}`
        for (let n = 2; ids.has(id); n++) id = `${file.path}#${startLine}:${info.name}~${n}`
        ids.add(id)
        const rec: Rec = { node: node as DefNode, anchor: info.anchor, file, sf, id, name: info.name, container: info.container, kind: info.kind, parent }
        recs.push(rec)
        byNode.set(node, rec)
        if (info.anchor !== node) byNode.set(info.anchor, rec)
        if (info.container !== null) {
          const m = classMethods.get(info.container) ?? new Map<string, Rec[]>()
          pushTo(m, info.name, rec)
          classMethods.set(info.container, m)
        }
        current = rec
      }
      if (ts.isClassLike(node) && node.name !== undefined) {
        const name = node.name.text
        types.push({ name, qualified: name, kind: 'class', file: file.path, start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.end) })
        for (const clause of node.heritageClauses ?? []) {
          if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue
          for (const t of clause.types) { const iface = t.expression.getText(sf); pushTo(implementsOf, iface, name) }
        }
      } else if (ts.isInterfaceDeclaration(node)) {
        types.push({ name: node.name.text, qualified: node.name.text, kind: 'interface', file: file.path, start: lineOf(sf, node.getStart(sf)), end: lineOf(sf, node.end) })
      }
      ts.forEachChild(node, child => visit(child, current))
    }
    visit(sf, null)
  }

  const implementation = (decl: TS.Declaration): TS.Node[] => {
    // an overload signature: the sibling with a body of the same name
    if ((ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl) || ts.isConstructorDeclaration(decl)) && decl.body === undefined) {
      const symbol = (decl as TS.NamedDeclaration).name !== undefined ? checker.getSymbolAtLocation((decl as TS.NamedDeclaration).name!) : undefined
      const impls = (symbol?.declarations ?? (ts.isConstructorDeclaration(decl) ? decl.parent.members.filter(ts.isConstructorDeclaration) : []))
        .filter(d => (ts.isFunctionDeclaration(d) || ts.isMethodDeclaration(d) || ts.isConstructorDeclaration(d)) && d.body !== undefined)
      if (impls.length > 0) return impls
    }
    // an interface method: every implementing class's method of the same name
    if (ts.isMethodSignature(decl) && ts.isInterfaceDeclaration(decl.parent)) {
      const name = decl.name.getText()
      const out: TS.Node[] = []
      for (const cls of implementsOf.get(decl.parent.name.text) ?? []) for (const rec of classMethods.get(cls)?.get(name) ?? []) out.push(rec.node)
      return out
    }
    if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined) return [decl.initializer]
    if (ts.isPropertyDeclaration(decl) && decl.initializer !== undefined) return [decl.initializer]
    return [decl]
  }

  const edges: CallEdge[] = []
  const seen = new Set<string>()
  let overApproximate = 0
  for (const file of files) {
    const sf = program.getSourceFile(`/${file.path}`)
    if (sf === undefined) continue
    const visit = (node: TS.Node, owner: Rec | null): void => {
      const self = byNode.get(node)
      const current = self !== undefined && self.node === node ? self : owner
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && current !== null) {
        let decls: TS.Declaration[] = []
        try {
          const sig = checker.getResolvedSignature(node)
          const d = sig?.getDeclaration()
          if (d !== undefined && d !== null && !ts.isJSDocSignature(d)) decls = [d as TS.Declaration]
        } catch { decls = [] }
        if (decls.length === 0) {
          const target = ts.isCallExpression(node) ? node.expression : node.expression
          const name = ts.isPropertyAccessExpression(target) ? target.name : target
          let symbol = checker.getSymbolAtLocation(name)
          if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = checker.getAliasedSymbol(symbol)
          decls = symbol?.declarations ?? []
        }
        const targets = new Set<Rec>()
        for (const decl of decls) for (const impl of implementation(decl)) { const rec = byNode.get(impl); if (rec !== undefined) targets.add(rec) }
        if (targets.size > 1) overApproximate++
        for (const target of targets) {
          const key = `${current.id}\u0000${target.id}`
          if (seen.has(key)) continue
          seen.add(key)
          edges.push({ from: current.id, to: target.id, line: lineOf(sf, node.getStart(sf)), candidates: targets.size })
        }
      }
      ts.forEachChild(node, child => visit(child, current))
    }
    visit(sf, null)
  }

  const definitions = recs.map((rec): Definition => {
    const start = rec.anchor.getStart(rec.sf)
    const end = rec.anchor.end
    const params = 'parameters' in rec.node ? rec.node.parameters : ([] as unknown as TS.NodeArray<TS.ParameterDeclaration>)
    const min = params.filter(p => p.questionToken === undefined && p.initializer === undefined && p.dotDotDotToken === undefined && !(p.name.getText(rec.sf) === 'this')).length
    const max = params.some(p => p.dotDotDotToken !== undefined) ? VARIADIC : params.filter(p => p.name.getText(rec.sf) !== 'this').length
    const text = rec.sf.text.slice(start, end)
    const body = 'body' in rec.node && rec.node.body !== undefined ? rec.node.body.getStart(rec.sf) : end
    const lang: Lang = /\.[cm]?tsx?$/u.test(rec.file.path) ? 'typescript' : 'javascript'
    return {
      id: rec.id, lang, name: rec.name, qualified: [rec.container, rec.name].filter(Boolean).join('.'), container: rec.container, kind: rec.kind,
      file: rec.file.path, start: lineOf(rec.sf, start), end: lineOf(rec.sf, end), startIndex: start, endIndex: end, arity: [min, max],
      signature: rec.sf.text.slice(start, body).replace(/\s+/gu, ' ').trim().slice(0, 300), returnType: 'type' in rec.node && rec.node.type !== undefined ? rec.node.type.getText(rec.sf) : null,
      template: 'typeParameters' in rec.node && (rec.node.typeParameters?.length ?? 0) > 0, macroDefined: null, macroHeavy: false,
      parent: rec.parent?.id ?? null, test: isTestPath(rec.file.path), metrics: { loc: codeLines(text), cyclo: cyclomatic(ts, rec.node), macros: 0, unsafe: [] }, hash: sha256(text),
    }
  })
  const includes = new Map(files.map(f => [f.path, tsSpecifiers(ts, f.text)]))
  return { definitions, edges, types, overApproximate, includes }
}

function scriptKind(ts: TypeScriptApi, name: string): TS.ScriptKind {
  if (name.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (name.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (/\.[cm]?js$/u.test(name)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

function cyclomatic(ts: TypeScriptApi, root: TS.Node): number {
  let n = 1
  const visit = (node: TS.Node): void => {
    if (node !== root && (ts.isFunctionLike(node) && !ts.isArrowFunction(node))) return
    switch (node.kind) {
      case ts.SyntaxKind.IfStatement: case ts.SyntaxKind.ForStatement: case ts.SyntaxKind.ForInStatement: case ts.SyntaxKind.ForOfStatement:
      case ts.SyntaxKind.WhileStatement: case ts.SyntaxKind.DoStatement: case ts.SyntaxKind.CaseClause: case ts.SyntaxKind.CatchClause: case ts.SyntaxKind.ConditionalExpression:
        n++
        break
      case ts.SyntaxKind.BinaryExpression: {
        const op = (node as TS.BinaryExpression).operatorToken.kind
        if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) n++
        break
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return n
}
