/**
 * The plan stage (B.2, maps/translation.md 3.3): units in dependency order, leaves first, about
 * 50 to 300 source lines each, mutual recursion collapsed into one unit, tiny definitions of one
 * file grouped, a skeleton unit per module first, modules in dependency order, and one wave per
 * level of the module graph (milestones). A definition is never split: a macro-heavy or large
 * definition is one unit however long it is. A pair may instead plan one unit per file and leave
 * out the skeleton step (`PlanOptions.unitScope` and `skeletons`, from `PairAdapter.planOptions`).
 */

import { condense, leavesFirst, levels } from './graph.js'
import { isHeader } from './lang.js'
import type { Definition, Lang, SymbolIndex } from './types.js'
import { basename, cmp, dirname, pushTo, sha256, stem } from './util.js'

export type ModuleRule = 'file-pair' | 'directory'

export interface PlanOptions {
  minLines?: number                 // a unit smaller than this takes in its neighbours of the same file (default 50)
  maxLines?: number                 // grouping never grows a unit past this (default 300)
  modules?: ModuleRule              // default 'file-pair': a header and its source are one module
  includeTests?: boolean            // default false: test definitions are carried tests, not units
  roots?: string[]                  // only definitions under these folders (default, '.' or '': all)
  /**
   * `definition` (default): units group definitions (the line limits above). `file`: one unit per
   * source file holding every definition of it, for a pair whose target is checked file by file
   * (a partly translated file cannot pass its tests); files in a cross-file cycle are one unit; an
   * oversized file stays whole. The line limits do not apply. A source file with no top-level
   * definition (a re-export index, constants, a top-level `main.js`) is a unit of its own with no
   * definitions, so every source file is translated. Its dependencies come from its imports
   * (`IndexedFile.includes`, relative specifiers resolved by `resolveImport`): a definition-less
   * file comes after the planned files it imports and before the planned files that import it;
   * imports between two files that both hold definitions add nothing (their call edges already
   * order them). A file unit's `lines` and `hash` are those of its whole files
   * (`IndexedFile.lines` and `hash`): a change to top-level code outside any definition makes
   * the unit stale.
   */
  unitScope?: 'definition' | 'file'
  /** File scope: the source languages whose definition-less files become units (default: the languages of the planned definitions). */
  langs?: Lang[]
  /** Default true: a skeleton unit per module first. False for a pair with no skeleton step (its bridge keeps the source usable). */
  skeletons?: boolean
  /**
   * Files never planned, matched against the file name (no folder; patterns without the `g`
   * flag): they have no unit and their definitions are not planned (a call into one counts as
   * external). A pair uses it for files its tools must keep in the source language, such as tool
   * configuration (`PlanDraft.excluded` lists them for the design).
   */
  exclude?: RegExp[]
}

export interface PlanUnit {
  id: string
  name: string
  module: string
  kind: 'skeleton' | 'body'
  defs: string[]
  files: string[]
  lines: number
  hash: string
  deps: string[]
  order: number
  tested: boolean
  macroHeavy: boolean
  complexity: number
  cycle: boolean
}
export interface PlanModule { id: string; name: string; order: number; wave: number; files: string[]; units: string[]; deps: string[]; lines: number }
export interface PlanDraft {
  v: 1
  modules: PlanModule[]
  units: PlanUnit[]
  waves: { wave: number; modules: string[] }[]
  stats: { definitions: number; units: number; skeletons: number; cycles: number; oversized: number; macroHeavy: number; tested: number; lines: number; external: number }
  /** Files left out by `PlanOptions.exclude` (inside the roots, not tests), sorted; absent in older plans. */
  excluded?: string[]
}

const span = (d: Definition): number => d.end - d.start + 1

/** The candidates a relative import specifier is tried as, in order (after the exact path). */
const IMPORT_SUFFIXES = ['', '.js', '.mjs', '.cjs', '.jsx', '/index.js', '/index.mjs', '/index.cjs', '/index.jsx']

/**
 * The planned file a relative import of `from` names, or null: only `./` and `../` specifiers (a
 * package name is never a planned file), resolved against the importing file's folder, tried as
 * the exact path, then with `.js`, `.mjs`, `.cjs` or `.jsx`, then as a folder with `index.js`,
 * `index.mjs`, `index.cjs` or `index.jsx`. A specifier that climbs above the workspace root resolves to nothing.
 */
export function resolveImport(from: string, spec: string, known: ReadonlySet<string>): string | null {
  const s = spec.replace(/\\/gu, '/').replace(/[?#].*$/u, '')
  if (!(s === '.' || s === '..' || s.startsWith('./') || s.startsWith('../'))) return null
  const parts = dirname(from).split('/').filter(p => p.length > 0)
  for (const part of s.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    parts.push(part)
  }
  const base = parts.join('/')
  for (const suffix of IMPORT_SUFFIXES) {
    const candidate = base.length === 0 ? suffix.replace(/^\//u, '') : `${base}${suffix}`
    if (candidate.length > 0 && known.has(candidate)) return candidate
  }
  return null
}

/** Module id of a file under a rule (header pairing taken from the index). */
export function moduleOf(file: string, rule: ModuleRule, pairs: ReadonlyMap<string, string>): string {
  if (rule === 'directory') return dirname(file) || '.'
  const source = isHeader(file) ? pairs.get(file) ?? file : file
  const dir = dirname(source)
  return dir.length > 0 ? `${dir}/${stem(source)}` : stem(source)
}

export function buildPlan(index: SymbolIndex, options: PlanOptions = {}): PlanDraft {
  const minLines = options.minLines ?? 50
  const maxLines = options.maxLines ?? 300
  const rule = options.modules ?? 'file-pair'
  // '.' (the campaign record's default root) or '' is the whole workspace; './src/' is 'src'
  const rootList = options.roots?.map(r => r.replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, ''))
  const roots = rootList === undefined || rootList.some(r => r === '' || r === '.') ? undefined : rootList
  const pairs = new Map<string, string>()
  for (const f of index.files) if (f.pairedWith !== null && isHeader(f.file)) pairs.set(f.file, f.pairedWith)
  const byId = new Map(index.definitions.map(d => [d.id, d]))
  const top = (id: string): string => {
    let current = byId.get(id)
    for (let guard = 0; current !== undefined && current.parent !== null && guard < 32; guard++) current = byId.get(current.parent)
    return current?.id ?? id
  }
  const fileInRoots = (file: string): boolean => roots === undefined || roots.some(r => file === r || file.startsWith(`${r}/`))
  const inRoots = (d: Definition): boolean => fileInRoots(d.file)
  const patterns = options.exclude ?? []
  const excludedFile = (file: string): boolean => patterns.length > 0 && patterns.some(p => p.test(basename(file)))
  const candidates = index.definitions.filter(d => d.parent === null && inRoots(d) && (options.includeTests === true || !d.test) && !excludedFile(d.file))
  // the files the exclusion keeps out (inside the roots, not tests, in the planned languages when given)
  const excluded = patterns.length === 0 ? [] : [...new Set(
    [...index.files, ...index.definitions.filter(d => d.parent === null)]
      .filter(f => (options.includeTests === true || !f.test) && (options.langs === undefined || options.langs.includes(f.lang)))
      .map(f => f.file),
  )].filter(f => fileInRoots(f) && excludedFile(f)).sort(cmp)
  const candidateIds = new Set(candidates.map(d => d.id))
  // nested definitions count for their top-level definition
  const nestedLines = new Map<string, boolean>()
  for (const d of index.definitions) if (d.parent !== null && d.macroHeavy) nestedLines.set(top(d.id), true)
  const edges: [string, string][] = []
  const tested = new Set<string>()
  for (const e of index.edges) {
    const from = byId.get(e.from)
    if (from?.test === true) tested.add(top(e.to))
    const a = top(e.from)
    const b = top(e.to)
    if (a !== b && candidateIds.has(a) && candidateIds.has(b)) edges.push([a, b])
  }
  const external = index.edges.filter(e => candidateIds.has(top(e.from)) && !candidateIds.has(top(e.to)) && !(byId.get(top(e.to))?.test ?? false)).length

  const nodeIds = candidates.map(d => d.id)
  const { components, of } = condense(nodeIds, edges)
  const compDefs = components.map(c => c.members.map(id => byId.get(id)!))
  const moduleOfDef = (d: Definition): string => moduleOf(d.file, rule, pairs)
  const order = leavesFirst(components, c => {
    const defs = compDefs[c.id]!
    return {
      tested: defs.some(d => tested.has(d.id)),
      complexity: defs.reduce((s, d) => s + d.metrics.cyclo, 0),
      key: `${defs[0]!.file}:${String(defs[0]!.start).padStart(8, '0')}`,
    }
  })

  // grouping: a small component joins the open unit of its file when every dependency is already placed
  // `files` and `hash` are set for a file unit (whole files); a definition unit hashes its definitions
  interface Group { defs: Definition[]; comps: number[]; lines: number; file: string; files: string[]; module: string; createdAt: number; hash?: string }
  const groups: Group[] = []
  const unitOfComp = new Map<number, number>()
  const open = new Map<string, number>() // module + file -> group index
  const byFile = options.unitScope === 'file'
  // file scope: the units each file unit depends on (from the file graph), by group index
  let fileUnitDeps: Set<number>[] | null = null
  if (byFile) {
    // one unit per file: the strongly connected groups of the file graph (a cross-file cycle is
    // one unit), leaves first; every definition component joins the group of its file (a
    // component spanning files is itself a cycle, so all its files are in one group)
    const fileOf = new Map(candidates.map(d => [d.id, d.file]))
    const indexed = new Map(index.files.map(f => [f.file, f]))
    const langs = new Set<Lang>(options.langs ?? candidates.map(d => d.lang))
    const defFiles = new Set(candidates.map(d => d.file))
    // a source file with no candidate definition (a re-export index, constants, a top-level main) is a unit of its own
    const bare = new Set(index.files.filter(f => !defFiles.has(f.file) && (options.includeTests === true || !f.test) && fileInRoots(f.file) && langs.has(f.lang) && !excludedFile(f.file)).map(f => f.file))
    const files = [...new Set([...defFiles, ...bare])].sort(cmp)
    const fileEdges: [string, string][] = []
    for (const [a, b] of edges) {
      const fa = fileOf.get(a)!
      const fb = fileOf.get(b)!
      if (fa !== fb) fileEdges.push([fa, fb])
    }
    // imports only order files (each file is checked on its own), so they must never merge files
    // that hold definitions into one cycle unit. Every import made by a definition-less file counts
    // (bare -> imported; two bare files importing each other still merge). A definition file's
    // import of a bare file counts only when the bare file cannot already reach the importer in
    // the file graph so far (calls lifted to files, the bare imports, and the definition imports
    // accepted before it): a definition file importing its own barrel (`a.js` imports
    // `./index.js`, which re-exports `./a.js`) stays before the barrel. Two definition files are
    // ordered by their calls alone.
    if (bare.size > 0) {
      const planned = new Set(files)
      const imports: [string, string][] = []
      for (const f of files) {
        for (const spec of indexed.get(f)?.includes ?? []) {
          const target = resolveImport(f, spec, planned)
          if (target !== null && target !== f && (bare.has(f) || bare.has(target))) imports.push([f, target])
        }
      }
      for (const edge of imports) if (bare.has(edge[0])) fileEdges.push(edge)
      const out = new Map<string, string[]>()
      for (const [a, b] of fileEdges) pushTo(out, a, b)
      // depth-first search with early exit on the file graph
      const reaches = (from: string, to: string): boolean => {
        const seen = new Set<string>([from])
        const stack = [from]
        while (stack.length > 0) {
          for (const next of out.get(stack.pop()!) ?? []) {
            if (next === to) return true
            if (!seen.has(next)) {
              seen.add(next)
              stack.push(next)
            }
          }
        }
        return false
      }
      for (const [importer, target] of imports) {
        if (bare.has(importer) || reaches(target, importer)) continue
        fileEdges.push([importer, target])
        pushTo(out, importer, target)
      }
    }
    const fileGraph = condense(files, fileEdges)
    const defsOfFile = new Map<string, Definition[]>()
    for (const d of candidates) pushTo(defsOfFile, d.file, d)
    const compsOfGroup = new Map<number, number[]>()
    for (const c of components) pushTo(compsOfGroup, fileGraph.of.get(fileOf.get(c.members[0]!)!)!, c.id)
    const fileOrder = leavesFirst(fileGraph.components, c => {
      const defs = c.members.flatMap(f => defsOfFile.get(f) ?? [])
      return { tested: defs.some(d => tested.has(d.id)), complexity: defs.reduce((s, d) => s + d.metrics.cyclo, 0), key: c.members[0]! }
    })
    for (const fid of fileOrder) {
      const members = fileGraph.components[fid]!.members.slice().sort(cmp)
      const defs = members.flatMap(f => (defsOfFile.get(f) ?? []).slice().sort((a, b) => a.start - b.start))
      const comps = compsOfGroup.get(fid) ?? []
      // the unit translates whole files: their lines and hashes (definition spans and hashes stand
      // in only for a file the index does not list)
      const fileLines = (f: string): number => indexed.get(f)?.lines ?? (defsOfFile.get(f) ?? []).reduce((s, d) => s + span(d), 0)
      const fileHash = (f: string): string => indexed.get(f)?.hash ?? sha256((defsOfFile.get(f) ?? []).map(d => d.hash).join('\n'))
      groups.push({
        defs, comps, lines: members.reduce((s, f) => s + fileLines(f), 0), file: members[0]!, files: members,
        module: moduleOf(members[0]!, rule, pairs), createdAt: groups.length, hash: sha256(members.map(f => `${f}=${fileHash(f)}`).join('\n')),
      })
      for (const cid of comps) unitOfComp.set(cid, groups.length - 1)
    }
    // the unit order follows the file graph (calls lifted to files plus the imports above)
    const groupOfFileComp = new Map(fileOrder.map((fid, gi) => [fid, gi]))
    fileUnitDeps = fileOrder.map(fid => new Set(fileGraph.components[fid]!.deps.map(dep => groupOfFileComp.get(dep)!)))
  }
  for (const cid of byFile ? [] : order) {
    const defs = compDefs[cid]!
    const lines = defs.reduce((s, d) => s + span(d), 0)
    const first = defs[0]!
    const module = moduleOfDef(first)
    const key = `${module}\u0000${first.file}`
    const at = open.get(key)
    const g = at === undefined ? undefined : groups[at]
    const depsPlaced = (group: Group, index: number): boolean => components[cid]!.deps.every(dep => {
      const u = unitOfComp.get(dep)
      return u !== undefined && (u === index || u < group.createdAt)
    })
    if (g !== undefined && at !== undefined && lines < minLines && g.lines < minLines && g.lines + lines <= maxLines && defs.length === 1 && depsPlaced(g, at)) {
      g.defs.push(...defs)
      g.comps.push(cid)
      g.lines += lines
      unitOfComp.set(cid, at)
      continue
    }
    const group: Group = { defs: [...defs], comps: [cid], lines, file: first.file, files: [], module, createdAt: groups.length }
    groups.push(group)
    unitOfComp.set(cid, groups.length - 1)
    if (lines < minLines && defs.length === 1) open.set(key, groups.length - 1)
    else open.delete(key)
  }

  // modules: ids, display names, dependencies between modules, order and waves
  const moduleIds = [...new Set(groups.map(g => g.module))]
  const stems = new Map<string, number>()
  for (const m of moduleIds) stems.set(basename(m), (stems.get(basename(m)) ?? 0) + 1)
  const displayName = (m: string): string => ((stems.get(basename(m)) ?? 0) > 1 ? m : basename(m))
  const moduleEdges: [string, string][] = []
  const unitDeps = fileUnitDeps ?? groups.map((g, gi) => {
    const out = new Set<number>()
    for (const cid of g.comps) for (const dep of components[cid]!.deps) { const u = unitOfComp.get(dep); if (u !== undefined && u !== gi) out.add(u) }
    return out
  })
  groups.forEach((g, gi) => { for (const u of unitDeps[gi]!) if (groups[u]!.module !== g.module) moduleEdges.push([g.module, groups[u]!.module]) })
  const moduleGraph = condense(moduleIds, moduleEdges)
  const moduleOrder = leavesFirst(moduleGraph.components, c => ({ tested: false, complexity: 0, key: c.members[0]! }))
  const moduleLevel = levels(moduleGraph.components, moduleOrder)
  const modulePosition = new Map<string, number>()
  let pos = 0
  for (const cid of moduleOrder) for (const m of moduleGraph.components[cid]!.members.slice().sort(cmp)) modulePosition.set(m, pos++)
  const sortedModules = moduleIds.slice().sort((a, b) => modulePosition.get(a)! - modulePosition.get(b)!)

  // units: skeletons first (module order), then bodies in leaves-first order
  const usedIds = new Set<string>()
  // unique without regard to case: evidence files are named after unit ids, and Windows and macOS
  // file systems would let `mod::Parse` and `mod::parse` overwrite each other's evidence
  const uniqueId = (base: string): string => {
    let id = base
    for (let n = 2; usedIds.has(id.toLowerCase()); n++) id = `${base}_${n}`
    usedIds.add(id.toLowerCase())
    return id
  }
  const units: PlanUnit[] = []
  const withSkeletons = options.skeletons !== false
  const skeletonOf = new Map<string, string>()
  if (withSkeletons) {
    for (const m of sortedModules) skeletonOf.set(m, uniqueId(`${displayName(m)}::(skeleton)`))
  }
  // a definition unit is named after its first definition, a file unit after its (first) file
  const bodyIds = groups.map(g => uniqueId(`${displayName(g.module)}::${byFile ? basename(g.file) : g.defs[0]!.name.replace(/\s+/gu, '')}`))
  // modules that depend on each other (one component of the module graph) are one wave and do
  // not wait for each other: their unit dependencies stay a DAG and no task depends in a circle
  const moduleDepsOf = new Map<string, Set<string>>()
  for (const [a, b] of moduleEdges) {
    if (a === b || moduleGraph.of.get(a) === moduleGraph.of.get(b)) continue
    moduleDepsOf.set(a, (moduleDepsOf.get(a) ?? new Set()).add(b))
  }
  for (const m of withSkeletons ? sortedModules : []) {
    const files = [...new Set(groups.filter(g => g.module === m).flatMap(g => [...g.files, ...g.defs.map(d => d.file)]))].sort(cmp)
    units.push({
      id: skeletonOf.get(m)!, name: skeletonOf.get(m)!, module: displayName(m), kind: 'skeleton', defs: [], files, lines: 0,
      hash: sha256(groups.filter(g => g.module === m).flatMap(g => g.defs.map(d => d.signature)).join('\n')),
      deps: [...(moduleDepsOf.get(m) ?? [])].map(dep => skeletonOf.get(dep)!).filter(Boolean).sort(cmp), order: 0,
      tested: false, macroHeavy: false, complexity: 0, cycle: false,
    })
  }
  groups.forEach((g, gi) => {
    const deps = new Set<string>()
    const skeleton = skeletonOf.get(g.module)
    if (skeleton !== undefined) deps.add(skeleton)
    for (const u of unitDeps[gi]!) deps.add(bodyIds[u]!)
    const files = [...new Set([...g.files, ...g.defs.map(d => d.file)])].sort(cmp)
    units.push({
      id: bodyIds[gi]!, name: bodyIds[gi]!, module: displayName(g.module), kind: 'body', defs: g.defs.map(d => d.id),
      files, lines: g.lines, hash: g.hash ?? sha256(g.defs.map(d => d.hash).join('\n')),
      deps: [...deps].sort(cmp), order: 0, tested: g.defs.some(d => tested.has(d.id)),
      macroHeavy: g.defs.some(d => d.macroHeavy || nestedLines.has(d.id)), complexity: g.defs.reduce((s, d) => s + d.metrics.cyclo, 0),
      cycle: files.length > 1 || g.comps.some(c => components[c]!.members.length > 1),
    })
  })
  units.forEach((u, i) => { u.order = i })
  const modules: PlanModule[] = sortedModules.map((m, i) => {
    const mine = units.filter(u => u.module === displayName(m))
    const comp = moduleGraph.of.get(m)!
    return {
      id: displayName(m), name: displayName(m), order: i, wave: moduleLevel[comp]! + 1,
      files: [...new Set(mine.flatMap(u => u.files))].sort(cmp), units: mine.map(u => u.id),
      deps: [...(moduleDepsOf.get(m) ?? [])].map(displayName).sort(cmp), lines: mine.reduce((s, u) => s + u.lines, 0),
    }
  })
  const waves = [...new Set(modules.map(m => m.wave))].sort((a, b) => a - b).map(wave => ({ wave, modules: modules.filter(m => m.wave === wave).map(m => m.id) }))
  const bodies = units.filter(u => u.kind === 'body')
  return {
    v: 1, modules, units, waves,
    stats: {
      definitions: candidates.length, units: bodies.length, skeletons: skeletonOf.size, cycles: components.filter(c => c.members.length > 1).length,
      oversized: bodies.filter(u => u.lines > maxLines).length, macroHeavy: bodies.filter(u => u.macroHeavy).length,
      tested: bodies.filter(u => u.tested).length, lines: bodies.reduce((s, u) => s + u.lines, 0), external,
    },
    excluded,
  }
}

export interface TargetCollision { target: string; modules: string[] }

/**
 * Target files that more than one planned module would write (N2): two modules whose names clean
 * to the same target name (`ab/c` and `a/bc` as Go packages, `a-b` and `a_b` as Rust modules), or
 * that differ only by letter case on a file system that ignores it. Each entry names the target
 * file (relative to the target root, as the adapter spells it for the first module) and the
 * modules, in plan order; the list is in target order. A campaign with a collision must not start:
 * one module would write over the other.
 */
export function targetCollisions(plan: PlanDraft, adapter: { targetPath(module: string, sourceFile: string): string }): TargetCollision[] {
  const byTarget = new Map<string, TargetCollision>()
  for (const m of plan.modules) {
    const sources = m.files.filter(f => !/\.(?:h|hh|hpp|hxx)$/iu.test(f))
    const targets = new Set((sources.length > 0 ? sources : m.files.length > 0 ? m.files : [m.id]).map(f => adapter.targetPath(m.name, f).replace(/\\/gu, '/')))
    for (const target of targets) {
      const key = target.toLowerCase()
      const hit = byTarget.get(key)
      if (hit === undefined) byTarget.set(key, { target, modules: [m.id] })
      else if (!hit.modules.includes(m.id)) hit.modules.push(m.id)
    }
  }
  return [...byTarget.values()].filter(c => c.modules.length > 1).sort((a, b) => cmp(a.target, b.target))
}

/** One AIDLC task per module (B.2), units as sub-items, in plan order; milestones are the waves. */
export function moduleTasks(plan: PlanDraft, pair: { from: string; to: string }): { module: string; title: string; milestone: string; subtasks: string[]; depends: string[] }[] {
  return plan.modules.map(m => ({
    module: m.id,
    title: `Translate ${m.name} from ${pair.from} to ${pair.to}`,
    milestone: `Wave ${m.wave}`,
    subtasks: m.units,
    depends: m.deps,
  }))
}
