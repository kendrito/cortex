/**
 * The indexer ladder of B.3: per language the best available tier, falling to the next one when a
 * tier is unavailable or fails, with the tier and the reason recorded for `campaign.json` and the
 * pane. The indexer reads nothing itself: it gets the file texts, the opened tree-sitter, the
 * TypeScript module and, from the host, language-server transports and a ctags runner (both
 * inside the session's confinement). Nothing here reaches the network.
 */

import { family, isHeader, isTestPath, langOf } from '../lang.js'
import type { CallEdge, Definition, External, IndexedFile, IndexTier, InventorySummary, Lang, SourceFile, SymbolIndex, TierInfo, TypeDef } from '../types.js'
import { TIER_LABELS, TS_API_LABEL } from '../types.js'
import { countLines, pushTo, sha256 } from '../util.js'
import { extractCFamily, prepareCFamilyText } from './cfamily.js'
import { outlineFromCtags, parseCtags } from './ctags.js'
import type { FileFacts } from './facts.js'
import { lex, macrosOf } from './lexer.js'
import type { MacroDef } from './lexer.js'
import { indexWithLsp } from './lsp.js'
import type { LspTransport } from './lsp.js'
import { resolveOutline, scanCFamilyOutline, scanGo, scanJs, scanPython, scanRustOutline } from './outline.js'
import { resolveCFamily } from './resolve-cfamily.js'
import { extractRust, resolveRust } from './rust.js'
import type { RustFacts } from './rust.js'
import { openTreeSitter } from './treesitter.js'
import type { TreeSitter } from './treesitter.js'
import { indexWithTypeScript, loadTypeScript } from './tsapi.js'
import type { TypeScriptApi } from './tsapi.js'

export interface LadderOptions {
  root?: string
  /** 'auto' opens the vendored files; null disables tier 2 (owner decision 6 declined, or a test). */
  treeSitter?: TreeSitter | null | 'auto'
  /** 'auto' resolves the `typescript` package; null forces the outline scanner. */
  typescript?: TypeScriptApi | null | 'auto'
  /** Host-provided language-server connections, per language (C and C++ only with compile_commands.json). */
  lsp?: Partial<Record<Lang, () => Promise<LspTransport | null>>>
  rootUri?: string
  /** Host-run universal-ctags: stdout of `ctagsArgv(paths, langs)`, or null when ctags is not on PATH. */
  ctags?: ((paths: string[], langs: Lang[]) => Promise<string | null>) | null
  lspTimeoutMs?: number
}

interface Part { definitions: Definition[]; edges: CallEdge[]; externals: External[]; types: TypeDef[]; overApproximate: number; pairs: { header: string; source: string }[]; parseErrors: Map<string, number>; includes: Map<string, string[]> }
const emptyPart = (): Part => ({ definitions: [], edges: [], externals: [], types: [], overApproximate: 0, pairs: [], parseErrors: new Map(), includes: new Map() })

/** Build the symbol index of a set of files. */
export async function buildIndex(files: readonly SourceFile[], options: LadderOptions = {}): Promise<SymbolIndex> {
  const groups = new Map<'cfamily' | 'rust' | 'js' | 'python' | 'go', SourceFile[]>()
  const langs = new Map<string, Lang>()
  for (const file of files) {
    const lang = langOf(file.path)
    if (lang === null) continue
    langs.set(file.path, lang)
    const key = family(lang)
    pushTo(groups, key, file)
  }
  let ts: TreeSitter | null = null
  let tsReason: string | null = null
  if (options.treeSitter === undefined || options.treeSitter === 'auto') {
    if (groups.has('cfamily') || groups.has('rust')) {
      try { ts = await openTreeSitter() } catch (error) { tsReason = error instanceof Error ? error.message : String(error) }
    }
  } else ts = options.treeSitter
  if (ts === null && tsReason === null) tsReason = 'tree-sitter disabled'

  const tiers: TierInfo[] = []
  const parts: Part[] = []
  const fileTier = new Map<string, IndexTier>()
  const record = (group: SourceFile[], tier: IndexTier, label: string, reason: string | null): void => {
    const byLang = new Map<Lang, number>()
    for (const f of group) { const l = langs.get(f.path)!; byLang.set(l, (byLang.get(l) ?? 0) + 1); fileTier.set(f.path, tier) }
    for (const [lang, n] of byLang) tiers.push({ lang, tier, label, reason, files: n })
  }

  for (const [key, group] of groups) {
    const reasons: string[] = []
    const groupLangs = [...new Set(group.map(f => langs.get(f.path)!))]
    // tier 1: a language server
    const connect = groupLangs.map(l => options.lsp?.[l]).find(c => c !== undefined)
    if (connect !== undefined && options.rootUri !== undefined) {
      try {
        const transport = await connect()
        if (transport !== null) {
          const result = await indexWithLsp(transport, group, { rootUri: options.rootUri, timeoutMs: options.lspTimeoutMs })
          parts.push({ ...emptyPart(), definitions: result.definitions, edges: result.edges, types: result.types })
          record(group, 1, TIER_LABELS[1], null)
          continue
        }
        reasons.push('language server not available')
      } catch (error) {
        reasons.push(`language server failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    // tier 2: tree-sitter (C, C++, Rust)
    if ((key === 'cfamily' || key === 'rust') && ts !== null) {
      try {
        const part = key === 'cfamily' ? await cfamilyTier2(ts, group, langs) : await rustTier2(ts, group)
        if (part !== null) {
          parts.push(part)
          record(group, 2, TIER_LABELS[2], reasons.length > 0 ? reasons.join('; ') : null)
          continue
        }
        reasons.push('grammar not loaded')
      } catch (error) {
        reasons.push(`tree-sitter failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    } else if (key === 'cfamily' || key === 'rust') reasons.push(tsReason ?? 'tree-sitter unavailable')
    // tier 4 with the TypeScript compiler API (exact; preferred over ctags for JavaScript and TypeScript)
    if (key === 'js') {
      const api = options.typescript === undefined || options.typescript === 'auto' ? await loadTypeScript() : options.typescript
      if (api !== null) {
        try {
          const result = indexWithTypeScript(api, group)
          parts.push({ ...emptyPart(), ...result })
          record(group, 4, TS_API_LABEL, null)
          continue
        } catch (error) {
          reasons.push(`TypeScript compiler API failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      } else reasons.push('TypeScript compiler API not resolvable')
    }
    // tier 3: ctags (definitions; calls read lexically)
    if (options.ctags !== undefined && options.ctags !== null && key !== 'js') {
      try {
        const out = await options.ctags(group.map(f => f.path), groupLangs)
        if (out !== null) {
          const outline = outlineFromCtags(parseCtags(out), group)
          const result = resolveOutline(outline)
          parts.push({ ...emptyPart(), ...result })
          record(group, 3, TIER_LABELS[3], reasons.length > 0 ? reasons.join('; ') : null)
          continue
        }
        reasons.push('ctags not on PATH')
      } catch (error) {
        reasons.push(`ctags failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    // tier 4: built-in outline scanners (always)
    parts.push(outlineTier(key, group, langs))
    record(group, 4, TIER_LABELS[4], reasons.length > 0 ? reasons.join('; ') : null)
  }
  return assemble(options.root ?? '', files, langs, tiers, parts, fileTier)
}

function sharedMacros(group: SourceFile[]): MacroDef[] {
  const out: MacroDef[] = []
  for (const file of group) if (isHeader(file.path)) out.push(...macrosOf(lex(file.text, 'c')))
  return out
}

async function cfamilyTier2(ts: TreeSitter, group: SourceFile[], langs: Map<string, Lang>): Promise<Part | null> {
  const cpp = await ts.parser('cpp')
  const c = await ts.parser('c')
  if (cpp === null && c === null) return null
  try {
    const macros = sharedMacros(group)
    const facts: FileFacts[] = []
    for (const file of group) {
      const lang = langs.get(file.path)!
      const parser = lang === 'c' ? c ?? cpp : cpp ?? c
      facts.push(extractCFamily(parser!, file.path, file.text, lang, macros))
    }
    const result = resolveCFamily(facts)
    const part = { ...emptyPart(), ...result }
    for (const f of facts) { part.parseErrors.set(f.file, f.parseErrors); part.includes.set(f.file, f.includes) }
    return part
  } finally {
    cpp?.delete()
    c?.delete()
  }
}

async function rustTier2(ts: TreeSitter, group: SourceFile[]): Promise<Part | null> {
  const parser = await ts.parser('rust')
  if (parser === null) return null
  try {
    const facts: RustFacts[] = group.map(file => extractRust(parser, file.path, file.text))
    const result = resolveRust(facts)
    const part = { ...emptyPart(), ...result }
    for (const f of facts) { part.parseErrors.set(f.file, f.parseErrors); part.includes.set(f.file, f.includes) }
    return part
  } finally {
    parser.delete()
  }
}

function outlineTier(key: string, group: SourceFile[], langs: Map<string, Lang>): Part {
  if (key === 'cfamily') {
    const macros = sharedMacros(group)
    const facts = group.map(f => scanCFamilyOutline(f.path, f.text, langs.get(f.path)!))
    for (const f of facts) f.macros.push(...macros.filter(m => !f.macros.some(own => own.name === m.name)))
    const part = { ...emptyPart(), ...resolveCFamily(facts) }
    for (const f of facts) part.includes.set(f.file, f.includes)
    return part
  }
  if (key === 'rust') {
    const facts = group.map(f => scanRustOutline(f.path, f.text))
    return { ...emptyPart(), ...resolveRust(facts) }
  }
  const outline = group.map(f => key === 'python' ? scanPython(f.path, f.text) : key === 'go' ? scanGo(f.path, f.text) : scanJs(f.path, f.text, langs.get(f.path)!))
  const part = { ...emptyPart(), ...resolveOutline(outline) }
  // JavaScript: every specifier as written; Python and Go: the imported module paths
  for (const o of outline) part.includes.set(o.file, o.specifiers ?? [...new Set([...o.imports.values()].map(i => i.module))])
  return part
}

function assemble(root: string, files: readonly SourceFile[], langs: Map<string, Lang>, tiers: TierInfo[], parts: Part[], fileTier: Map<string, IndexTier>): SymbolIndex {
  const definitions = parts.flatMap(p => p.definitions).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.start - b.start))
  const edges = parts.flatMap(p => p.edges)
  const externals = parts.flatMap(p => p.externals)
  const types = parts.flatMap(p => p.types)
  const pairs = parts.flatMap(p => p.pairs)
  const paired = new Map<string, string>()
  for (const pair of pairs) { paired.set(pair.header, pair.source); if (!paired.has(pair.source)) paired.set(pair.source, pair.header) }
  const indexed: IndexedFile[] = []
  for (const file of files) {
    const lang = langs.get(file.path)
    if (lang === undefined) continue
    indexed.push({
      file: file.path, lang, lines: countLines(file.text), hash: sha256(file.text), tier: fileTier.get(file.path) ?? 4,
      includes: parts.map(p => p.includes.get(file.path)).find(i => i !== undefined) ?? [],
      pairedWith: paired.get(file.path) ?? null,
      parseErrors: parts.map(p => p.parseErrors.get(file.path)).find(n => n !== undefined) ?? 0,
      test: isTestPath(file.path),
    })
  }
  const byLang: InventorySummary['byLang'] = {}
  for (const f of indexed) {
    const entry = byLang[f.lang] ?? { files: 0, lines: 0, definitions: 0 }
    entry.files++
    entry.lines += f.lines
    byLang[f.lang] = entry
  }
  for (const d of definitions) { const entry = byLang[d.lang]; if (entry !== undefined) entry.definitions++ }
  const summary: InventorySummary = {
    files: indexed.length, lines: indexed.reduce((s, f) => s + f.lines, 0), definitions: definitions.length, edges: edges.length, externals: externals.length,
    overApproximateCalls: parts.reduce((s, p) => s + p.overApproximate, 0),
    templates: definitions.filter(d => d.template).length, macroHeavy: definitions.filter(d => d.macroHeavy).length, macroDefined: definitions.filter(d => d.macroDefined !== null).length,
    headersPaired: pairs.length, parseErrors: indexed.reduce((s, f) => s + f.parseErrors, 0), byLang,
  }
  return { v: 1, root, tiers, files: indexed, definitions, edges, externals, types, summary }
}

/** One definition's range check. */
export interface RangeCheck { id: string; complete: boolean; reason: string | null }

const TOP_DEFS: Readonly<Partial<Record<Lang, ReadonlySet<string>>>> = {
  c: new Set(['function_definition']),
  cpp: new Set(['function_definition', 'template_declaration']),
  rust: new Set(['function_item']),
}

/**
 * "Every emitted unit range is a complete definition": each tier-2 definition's text, parsed on
 * its own with the same grammar, has no error node and is one top-level definition.
 */
export async function verifyRanges(index: SymbolIndex, files: readonly SourceFile[], ts: TreeSitter): Promise<RangeCheck[]> {
  const out: RangeCheck[] = []
  const texts = new Map(files.map(f => [f.path, f.text]))
  const elided = new Map<string, string>()
  const tiers = new Map(index.files.map(f => [f.file, f.tier]))
  let headerMacros: ReturnType<typeof macrosOf> | null = null // read once, for every C or C++ file
  const parsers = new Map<Lang, Awaited<ReturnType<TreeSitter['parser']>>>()
  try {
    for (const def of index.definitions) {
      const tier = tiers.get(def.file)
      const kinds = TOP_DEFS[def.lang]
      if (tier !== 2 || kinds === undefined) continue
      let parser = parsers.get(def.lang)
      if (parser === undefined) { parser = await ts.parser(def.lang); parsers.set(def.lang, parser) }
      const source = texts.get(def.file)
      if (parser === null || source === undefined) { out.push({ id: def.id, complete: false, reason: 'no parser or text' }); continue }
      let text = elided.get(def.file)
      if (text === undefined) {
        if (def.lang !== 'rust' && headerMacros === null) headerMacros = files.filter(f => isHeader(f.path)).flatMap(f => macrosOf(lex(f.text, 'c')))
        text = def.lang === 'rust' ? source : prepareCFamilyText(source, headerMacros ?? []).text
        elided.set(def.file, text)
      }
      const slice = text.slice(def.startIndex, def.endIndex)
      const tree = parser.parse(slice)
      if (tree === null) { out.push({ id: def.id, complete: false, reason: 'no tree' }); continue }
      try {
        const root = tree.rootNode
        const tops = root.namedChildren.filter(n => n !== null && n.type !== 'comment' && n.type !== 'line_comment' && n.type !== 'block_comment')
        const ok = !root.hasError && tops.length === 1 && kinds.has(tops[0]!.type)
        out.push({ id: def.id, complete: ok, reason: ok ? null : root.hasError ? 'parse error' : `top-level nodes: ${tops.map(n => n!.type).join(', ')}` })
      } finally {
        tree.delete()
      }
    }
  } finally {
    for (const parser of parsers.values()) parser?.delete()
  }
  return out
}
