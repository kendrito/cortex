import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex } from '../../src/campaign/indexer/ladder.js'
import { openTreeSitter } from '../../src/campaign/indexer/treesitter.js'
import { adapterFor } from '../../src/campaign/adapters/registry.js'
import { buildPlan, moduleTasks, resolveImport } from '../../src/campaign/plan.js'
import { TOOL_CONFIG, jsTsScaffold } from '../../src/campaign/adapters/js-ts.js'
import { draftDesign, renderDesign } from '../../src/campaign/design.js'
import { CampaignStore } from '../../src/campaign/store.js'
import type { CallEdge, Definition, IndexedFile, SymbolIndex } from '../../src/campaign/types.js'
import { TIER_LABELS, TS_API_LABEL } from '../../src/campaign/types.js'
import { buildCampaignBlock } from '../../src/campaign/block.js'
import { junitOutcome, junitXml } from '../../src/campaign/junit.js'
import { applyEvent, foldLedger } from '../../src/campaign/ledger.js'
import { buildSummary } from '../../src/campaign/summary.js'
import { validateCampaign } from '../../src/contract/index.js'
import type { UnitState } from '../../src/contract/index.js'
import { at } from './helpers.js'
import { readCorpus } from './helpers.js'

function def(file: string, start: number, lines: number, name: string, extra: Partial<Definition> = {}): Definition {
  return {
    id: `${file}#${start}:${name}`, lang: 'cpp', name, qualified: name, container: null, kind: 'function', file, start, end: start + lines - 1,
    startIndex: start * 10, endIndex: (start + lines) * 10, arity: [0, 0], signature: `int ${name}()`, returnType: 'int', template: false,
    macroDefined: null, macroHeavy: false, parent: null, test: false, metrics: { loc: lines, cyclo: 1, macros: 0, unsafe: [] }, hash: `h:${name}`, ...extra,
  }
}
/**
 * An index of the definitions: each file in the language of its first definition, as long as its
 * last definition, hashed by name. `files` overrides fields of listed files or adds files (a
 * definition-less file needs at least `file` and `lang`).
 */
function index(defs: Definition[], edges: [Definition, Definition][], pairs: [string, string][] = [], files: (Partial<IndexedFile> & { file: string })[] = []): SymbolIndex {
  const names = [...new Set([...defs.map(d => d.file), ...files.map(f => f.file)])]
  const fileOf = (file: string): IndexedFile => {
    const mine = defs.filter(d => d.file === file)
    return {
      file, lang: mine[0]?.lang ?? 'cpp', lines: Math.max(1, ...mine.map(d => d.end)), hash: `fh:${file}`, tier: 2, includes: [],
      pairedWith: pairs.find(p => p[0] === file)?.[1] ?? pairs.find(p => p[1] === file)?.[0] ?? null, parseErrors: 0, test: false,
      ...files.find(f => f.file === file),
    }
  }
  return {
    v: 1, root: '', tiers: [], externals: [], types: [],
    files: names.map(fileOf),
    definitions: defs, edges: edges.map(([a, b]): CallEdge => ({ from: a.id, to: b.id, line: a.start, candidates: 1 })),
    summary: { files: names.length, lines: 0, definitions: defs.length, edges: edges.length, externals: 0, overApproximateCalls: 0, templates: 0, macroHeavy: 0, macroDefined: 0, headersPaired: 0, parseErrors: 0, byLang: {} },
  }
}

test('tiny leaf definitions of one file are grouped up to the size limits; dependencies stay ordered', () => {
  const a = def('src/geo.cpp', 1, 10, 'a')
  const b = def('src/geo.cpp', 20, 10, 'b')
  const c = def('src/geo.cpp', 40, 10, 'c')
  const big = def('src/geo.cpp', 60, 120, 'big')
  const user = def('src/geo.cpp', 200, 30, 'user')
  const plan = buildPlan(index([a, b, c, big, user], [[user, a], [user, big], [big, c]]))
  const bodies = plan.units.filter(u => u.kind === 'body')
  const unitOf = (d: Definition) => bodies.find(u => u.defs.includes(d.id))!
  // leaves first: a, c, big, b, user. a and c are tiny leaves of one file (one unit); big closes
  // the open group; b opens a new one and user, whose dependencies are all placed before it, joins it
  assert.equal(unitOf(a), unitOf(c))
  assert.equal(unitOf(b), unitOf(user))
  assert.notEqual(unitOf(big), unitOf(a))
  assert.equal(bodies.length, 3)
  assert.ok(bodies.every(u => u.lines <= 300 || u.defs.length === 1))
  // order: every unit after the units it depends on, skeletons first
  const pos = new Map(plan.units.map(u => [u.id, u.order]))
  for (const u of plan.units) for (const dep of u.deps) assert.ok(pos.get(dep)! < u.order, `${dep} before ${u.id}`)
  assert.equal(plan.units[0]!.kind, 'skeleton')
  assert.ok(unitOf(user).deps.includes(unitOf(big).id))
})

test('mutual recursion is one unit; a macro-heavy or oversized definition is never split', () => {
  const even = def('src/num.cpp', 1, 20, 'is_even')
  const odd = def('src/num.cpp', 30, 20, 'is_odd')
  const huge = def('src/num.cpp', 60, 900, 'huge', { macroHeavy: true })
  const plan = buildPlan(index([even, odd, huge], [[even, odd], [odd, even], [huge, even]]))
  const bodies = plan.units.filter(u => u.kind === 'body')
  const cycle = bodies.find(u => u.defs.includes(even.id))!
  assert.deepEqual([...cycle.defs].sort(), [even.id, odd.id].sort())
  assert.equal(cycle.cycle, true)
  const h = bodies.find(u => u.defs.includes(huge.id))!
  assert.deepEqual(h.defs, [huge.id])
  assert.equal(h.macroHeavy, true)
  assert.equal(plan.stats.oversized, 1)
  assert.equal(plan.stats.cycles, 1)
})

test('modules follow header pairing, are ordered leaves first and form waves; tests are carried, not translated', () => {
  const area = def('src/shape.cpp', 1, 10, 'area')
  const inline = def('src/shape.h', 5, 3, 'inline_helper')
  const draw = def('src/render.cpp', 1, 10, 'draw')
  const t = def('tests/render_test.cpp', 1, 10, 'test_draw', { test: true })
  const plan = buildPlan(index([area, inline, draw, t], [[draw, area], [t, draw], [area, inline]], [['src/shape.h', 'src/shape.cpp']]))
  assert.deepEqual(plan.modules.map(m => m.id), ['shape', 'render'])
  assert.deepEqual(plan.modules.map(m => m.wave), [1, 2])
  assert.deepEqual(plan.waves, [{ wave: 1, modules: ['shape'] }, { wave: 2, modules: ['render'] }])
  assert.ok(plan.units.every(u => !u.defs.includes(t.id)), 'the test definition is not a unit')
  const drawUnit = plan.units.find(u => u.defs.includes(draw.id))!
  assert.equal(drawUnit.tested, true, 'a definition a test calls counts as tested')
  assert.equal(plan.units.find(u => u.defs.includes(inline.id))!.module, 'shape', 'the header definition joins its source module')
  const tasks = moduleTasks(plan, { from: 'C++', to: 'Rust' })
  assert.equal(tasks[0]!.title, 'Translate shape from C++ to Rust')
  assert.deepEqual(tasks[1]!.depends, ['shape'])
  assert.equal(plan.modules[1]!.deps[0], 'shape')
})

test('the json11 corpus plans deterministically with every dependency before its dependents', { timeout: 120_000 }, async () => {
  const ts = await openTreeSitter()
  const files = readCorpus('cpp/json11', ['json11.hpp', 'json11.cpp', 'test.cpp'])
  const idx = await buildIndex(files, { treeSitter: ts, typescript: null })
  const one = buildPlan(idx)
  const two = buildPlan(await buildIndex(files, { treeSitter: ts, typescript: null }))
  assert.deepEqual(one.units.map(u => u.id), two.units.map(u => u.id))
  assert.deepEqual(one.modules.map(m => m.id), ['json11'])
  assert.ok(one.stats.units >= 10)
  assert.equal(one.stats.tested > 0, true)
  const pos = new Map(one.units.map(u => [u.id, u.order]))
  for (const u of one.units) for (const dep of u.deps) assert.ok(pos.get(dep)! < u.order)
  assert.ok(one.units.filter(u => u.kind === 'body').every(u => u.lines >= 1))
})

test('two modules that call each other: one wave, unit dependencies stay a DAG, no circular module or task dependency', () => {
  const parse = def('src/parser.cpp', 1, 10, 'parse')
  const parseList = def('src/parser.cpp', 20, 10, 'parse_list')
  const lex = def('src/lexer.cpp', 1, 10, 'lex')
  const lexNested = def('src/lexer.cpp', 20, 10, 'lex_nested')
  // parser -> lexer (parse calls lex) and lexer -> parser (lex_nested calls parse_list)
  const plan = buildPlan(index([parse, parseList, lex, lexNested], [[parse, lex], [lexNested, parseList]]))
  assert.deepEqual(plan.modules.map(m => m.id).sort(), ['lexer', 'parser'])
  assert.equal(new Set(plan.modules.map(m => m.wave)).size, 1, 'both modules land in the same wave')
  assert.equal(plan.waves.length, 1)
  const pos = new Map(plan.units.map(u => [u.id, u.order]))
  for (const u of plan.units) for (const dep of u.deps) assert.ok(pos.get(dep)! < u.order, `${dep} before ${u.id}: unit dependencies form a DAG`)
  for (const m of plan.modules) for (const dep of m.deps) {
    const other = plan.modules.find(x => x.id === dep)!
    assert.ok(!other.deps.includes(m.id), `${m.id} and ${dep} do not depend on each other`)
  }
  const tasks = moduleTasks(plan, { from: 'C++', to: 'Rust' })
  assert.ok(tasks.every(t => t.depends.length === 0), 'no task waits for a module of its own component')
  const skeletons = plan.units.filter(u => u.kind === 'skeleton')
  assert.ok(skeletons.every(s => s.deps.length === 0), 'skeletons of one component do not wait for each other')
})

test('unit ids differing only by case stay distinct on case-insensitive file systems (evidence files)', () => {
  const upper = def('src/mod.cpp', 1, 80, 'Parse')
  const lower = def('src/mod.cpp', 100, 80, 'parse')
  const plan = buildPlan(index([upper, lower], []))
  const ids = plan.units.filter(u => u.kind === 'body').map(u => u.id)
  assert.equal(ids.length, 2)
  assert.equal(new Set(ids.map(id => id.toLowerCase())).size, 2, ids.join(', '))
  const refs = ids.map(id => CampaignStore.evidenceRef(id).toLowerCase())
  assert.notEqual(refs[0], refs[1], `distinct evidence files: ${refs.join(', ')}`)
})

test('unitScope file: a JavaScript file of three 40-line functions is one unit, where definition units would split it', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript', signature: `function ${name}()` })
  const f1 = js('src/text.js', 1, 40, 'first')
  const f2 = js('src/text.js', 50, 40, 'second')
  const f3 = js('src/text.js', 100, 40, 'third')
  const idx = index([f3, f1, f2], [[f3, f1]])
  const split = buildPlan(idx).units.filter(u => u.kind === 'body')
  assert.ok(split.length > 1, 'definition units split a file over about 100 lines')
  const plan = buildPlan(idx, { unitScope: 'file', skeletons: false })
  assert.equal(plan.units.length, 1)
  const unit = plan.units[0]!
  assert.equal(unit.kind, 'body')
  assert.deepEqual(unit.defs, [f1.id, f2.id, f3.id], 'every definition of the file, in file order')
  assert.deepEqual(unit.files, ['src/text.js'])
  assert.equal(unit.lines, 139, 'the whole file (its last definition ends at line 139), not the sum of the definition spans')
  assert.equal(unit.id, 'text::text.js')
  assert.equal(unit.cycle, false)
  assert.deepEqual(unit.deps, [])
  assert.deepEqual(plan.stats.skeletons, 0)
  assert.equal(plan.stats.units, 1)
  // an oversized file stays whole
  const big = buildPlan(index([js('src/big.js', 1, 400, 'a'), js('src/big.js', 410, 400, 'b')], []), { unitScope: 'file', skeletons: false })
  assert.equal(big.units.length, 1)
  assert.equal(big.stats.oversized, 1)
})

test('unitScope file: two files that call each other are one unit, ordered before the file that uses them', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const parse = js('src/parser.js', 1, 10, 'parse')
  const parseList = js('src/parser.js', 20, 10, 'parseList')
  const lex = js('src/lexer.js', 1, 10, 'lex')
  const lexNested = js('src/lexer.js', 20, 10, 'lexNested')
  const main = js('src/main.js', 1, 10, 'main')
  const util = js('src/util.js', 1, 10, 'trim')
  // parser.js -> lexer.js and lexer.js -> parser.js (no definition-level cycle); main.js -> parser.js; lexer.js -> util.js
  const plan = buildPlan(index([main, parse, parseList, lex, lexNested, util], [[parse, lex], [lexNested, parseList], [main, parse], [lex, util]]), { unitScope: 'file', skeletons: false })
  assert.equal(plan.units.length, 3)
  assert.ok(plan.units.every(u => u.kind === 'body'))
  const both = plan.units.find(u => u.defs.includes(parse.id))!
  assert.deepEqual(both.files, ['src/lexer.js', 'src/parser.js'])
  assert.deepEqual([...both.defs].sort(), [lex.id, lexNested.id, parse.id, parseList.id].sort())
  assert.equal(both.cycle, true, 'a cross-file cycle is marked')
  const pos = new Map(plan.units.map(u => [u.id, u.order]))
  for (const u of plan.units) for (const dep of u.deps) assert.ok(pos.get(dep)! < u.order, `${dep} before ${u.id}`)
  const mainUnit = plan.units.find(u => u.defs.includes(main.id))!
  const utilUnit = plan.units.find(u => u.defs.includes(util.id))!
  assert.deepEqual(mainUnit.deps, [both.id])
  assert.deepEqual(both.deps, [utilUnit.id])
  assert.deepEqual(plan.units.map(u => u.id), [utilUnit.id, both.id, mainUnit.id], 'leaves first')
  for (const m of plan.modules) assert.ok(m.units.length > 0, `module ${m.id} has units`)
})

test('the js->ts adapter plans file units with no skeleton units; the other pairs keep the defaults', () => {
  const opts = adapterFor('js->ts').planOptions
  assert.deepEqual(opts, { unitScope: 'file', skeletons: false, langs: ['javascript'], exclude: [...TOOL_CONFIG] })
  for (const id of ['cpp->rust', 'py->go', 'refactor:in-place'] as const) assert.equal(adapterFor(id).planOptions, undefined, id)
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const words = js('src/slug.js', 40, 30, 'words')
  const page = js('src/page.js', 1, 60, 'render')
  const plan = buildPlan(index([slug, words, page], [[page, slug], [slug, words]]), opts)
  assert.equal(plan.units.filter(u => u.kind === 'skeleton').length, 0, 'no skeleton units')
  assert.equal(plan.stats.skeletons, 0)
  assert.deepEqual(plan.units.map(u => u.files), [['src/slug.js'], ['src/page.js']])
  assert.ok(plan.units.every(u => u.deps.every(d => !d.includes('(skeleton)'))))
  assert.deepEqual(moduleTasks(plan, { from: 'JavaScript', to: 'TypeScript' }).map(t => t.subtasks.length), [1, 1])
})

test('unitScope file: a source file with no definitions and no imports is a leaf unit of its own; tests, other languages and files outside the roots are not', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const page = js('src/page.js', 1, 60, 'render')
  const idx = index([slug, page], [[page, slug]], [], [
    { file: 'src/index.js', lang: 'javascript', lines: 3, hash: 'fh:index' },
    { file: 'src/slug.test.js', lang: 'javascript', lines: 20, test: true },
    { file: 'src/native.cpp', lang: 'cpp', lines: 10 },
    { file: 'scripts/build.js', lang: 'javascript', lines: 8 },
  ])
  for (const opts of [{ ...adapterFor('js->ts').planOptions, roots: ['src'] }, { unitScope: 'file' as const, skeletons: false, roots: ['src'] }]) {
    const plan = buildPlan(idx, opts)
    const entry = plan.units.find(u => u.files.includes('src/index.js'))
    assert.ok(entry !== undefined, 'the definition-less file is planned')
    assert.equal(entry.kind, 'body')
    assert.deepEqual(entry.defs, [])
    assert.deepEqual(entry.files, ['src/index.js'])
    assert.deepEqual(entry.deps, [], 'a leaf: no dependencies')
    assert.equal(entry.lines, 3, 'the lines of the whole file')
    assert.equal(entry.id, 'index::index.js')
    assert.equal(entry.cycle, false)
    assert.deepEqual(plan.units.map(u => u.files[0]), ['src/index.js', 'src/slug.js', 'src/page.js'], 'leaves first: the index and slug.js before page.js, which uses slug.js')
    assert.equal(plan.stats.units, 3)
    assert.equal(plan.stats.lines, 3 + 30 + 60)
    assert.ok(!plan.units.some(u => u.files.some(f => f === 'src/slug.test.js' || f === 'src/native.cpp' || f === 'scripts/build.js')), 'no unit for a test file, another language or a file outside the roots')
    assert.ok(plan.modules.some(m => m.id === 'index' && m.units.length === 1 && m.files.includes('src/index.js')))
  }
  // definition scope keeps its rule: definitions only
  assert.ok(!buildPlan(idx, { roots: ['src'] }).units.some(u => u.files.includes('src/index.js')))
})

test('unitScope file: a unit hashes and counts its whole files, so a change outside every definition makes it stale', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 10, 20, 'slugify')
  const opts = adapterFor('js->ts').planOptions
  const before = buildPlan(index([slug], [], [], [{ file: 'src/slug.js', lines: 75, hash: 'one' }]), opts).units[0]!
  const after = buildPlan(index([slug], [], [], [{ file: 'src/slug.js', lines: 75, hash: 'two' }]), opts).units[0]!
  assert.equal(before.lines, 75, 'the lines of the file, not the 20 of its definition')
  assert.notEqual(before.hash, after.hash, 'only the file hash changed (top-level code), and the unit hash follows it')
  assert.equal(before.id, after.id)
  const same = buildPlan(index([slug], [], [], [{ file: 'src/slug.js', lines: 75, hash: 'one' }]), opts).units[0]!
  assert.equal(same.hash, before.hash, 'deterministic')
  // definition units still hash their definitions: a file hash change alone leaves them as they were
  const d1 = buildPlan(index([slug], [], [], [{ file: 'src/slug.js', hash: 'one' }])).units.find(u => u.kind === 'body')!
  const d2 = buildPlan(index([slug], [], [], [{ file: 'src/slug.js', hash: 'two' }])).units.find(u => u.kind === 'body')!
  assert.equal(d1.hash, d2.hash)
  assert.equal(d1.lines, 20)
})

test('a body unit with no definitions goes through the block, the summary and the JUnit report like any other', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const plan = buildPlan(index([slug], [], [], [{ file: 'src/index.js', lang: 'javascript', lines: 4 }]), adapterFor('js->ts').planOptions)
  const entry = plan.units.find(u => u.defs.length === 0)!
  assert.equal(entry.kind, 'body')
  const fold = foldLedger(plan.units.map(u => u.id), '', at(0))
  const path: UnitState[] = ['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified']
  path.forEach((to, i) => assert.ok(applyEvent(fold, { ts: at(i + 1), unit: entry.id, from: fold.units.get(entry.id)!.state, to, actor: 'tr1', attempt: 1, note: null, evidenceRef: null, ...(to === 'compiling' ? { round: 1 } : {}) }), to))
  const block = buildCampaignBlock({
    id: 'c1', stage: 'running', pair: { from: 'JavaScript', to: 'TypeScript' }, files: 2, plan, fold, evidence: new Map(), live: new Map(),
    unsafeBudget: 0, indexTier: null, liveVerified: false, lintTool: 'TypeScript strict', bridge: 'Stays JavaScript', eta: null, at: at(9),
  })
  const v = validateCampaign(block)
  assert.deepEqual(v.ok ? [] : v.problems, [])
  assert.equal(block.units?.length, 2)
  assert.equal(block.totals.verified, 1)
  assert.deepEqual(block.loc, { total: 34, verified: 4 })
  const summary = buildSummary(plan, fold, new Map(), at(9))
  assert.deepEqual(summary.units, { total: 2, verified: 1, percent: 50 })
  assert.equal(summary.lines.verified, 4)
  assert.equal(summary.skeletons.total, 0)
  const unit = { id: entry.id, name: entry.name, level: 'tests-only' as const, timeMs: 10, pairs: 0, tests: 3 }
  assert.equal(junitOutcome(unit, 'tests-only'), 'passed')
  const xml = junitXml({ module: entry.module, requirement: 'REQ-1', testFile: 'test/index.test.js', at: at(9), floor: 'tests-only', units: [unit] })
  assert.ok(xml.includes(`name="${entry.id}"`), "the unit is a testcase")
  assert.match(xml, /tests="1"/u)
  assert.ok(!/<failure|<skipped/u.test(xml))
})

test('resolveImport: relative specifiers only, tried as written, with .js .mjs .cjs .jsx, then as a folder index', () => {
  const known = new Set(['src/slug.js', 'src/page.mjs', 'src/view.jsx', 'src/lib/index.js', 'src/util/index.cjs', 'src/components/index.jsx', 'main.js', 'index.js'])
  assert.equal(resolveImport('src/index.js', './slug.js', known), 'src/slug.js')
  assert.equal(resolveImport('src/index.js', './slug', known), 'src/slug.js')
  assert.equal(resolveImport('src/index.js', './page', known), 'src/page.mjs')
  assert.equal(resolveImport('src/index.js', './view', known), 'src/view.jsx')
  assert.equal(resolveImport('src/index.js', './lib', known), 'src/lib/index.js')
  assert.equal(resolveImport('src/index.js', './lib/', known), 'src/lib/index.js')
  assert.equal(resolveImport('src/a/b.js', '../util', known), 'src/util/index.cjs')
  assert.equal(resolveImport('src/main.js', './components', known), 'src/components/index.jsx', 'a folder whose entry is index.jsx')
  assert.equal(resolveImport('src/a/b.js', '../../main.js', known), 'main.js')
  assert.equal(resolveImport('src/x.js', '..', known), 'index.js', 'the workspace root folder resolves to its index')
  assert.equal(resolveImport('src/index.js', 'slug', known), null, 'a package name is never a planned file')
  assert.equal(resolveImport('src/index.js', 'lodash/fp', known), null)
  assert.equal(resolveImport('main.js', '../main.js', known), null, 'climbing above the workspace root resolves to nothing')
  assert.equal(resolveImport('src/index.js', './missing', known), null)
})

test('unitScope file: a definition-less index that re-exports comes after the files it imports and depends on their units', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const page = js('src/page.js', 1, 60, 'render')
  const idx = index([slug, page], [[page, slug]], [], [
    { file: 'src/index.js', lang: 'javascript', lines: 2, includes: ['./slug.js', './page'] },
    // a top-level main that imports the bare index: main after index
    { file: 'src/main.js', lang: 'javascript', lines: 2, includes: ['./index.js', 'node:fs', 'lodash'] },
  ])
  const plan = buildPlan(idx, adapterFor('js->ts').planOptions)
  const unitOf = (file: string) => plan.units.find(u => u.files.includes(file))!
  assert.deepEqual(plan.units.map(u => u.files[0]), ['src/slug.js', 'src/page.js', 'src/index.js', 'src/main.js'], 'leaves first: the index after the files it re-exports')
  assert.deepEqual(unitOf('src/index.js').deps, [unitOf('src/page.js').id, unitOf('src/slug.js').id].sort())
  assert.deepEqual(unitOf('src/main.js').deps, [unitOf('src/index.js').id])
  assert.deepEqual(unitOf('src/page.js').deps, [unitOf('src/slug.js').id], 'calls still order the definition files')
  const pos = new Map(plan.units.map(u => [u.id, u.order]))
  for (const u of plan.units) for (const dep of u.deps) assert.ok(pos.get(dep)! < u.order, `${dep} before ${u.id}`)
  // the module of the index depends on the modules it imports, and comes in a later wave
  const indexModule = plan.modules.find(m => m.files.includes('src/index.js'))!
  assert.deepEqual(indexModule.deps, ['page', 'slug'])
  assert.ok(indexModule.wave > plan.modules.find(m => m.files.includes('src/slug.js'))!.wave)
})

test('unitScope file: a definition-less file that a definition file imports comes first, and imports between two definition files add nothing', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const extra = js('src/extra.js', 1, 10, 'extra')
  const idx = index([slug, extra], [], [], [
    { file: 'src/consts.js', lang: 'javascript', lines: 3 },
    { file: 'src/slug.js', includes: ['./consts.js'] },
    { file: 'src/extra.js', includes: ['./slug.js'] },
  ])
  const plan = buildPlan(idx, adapterFor('js->ts').planOptions)
  const unitOf = (file: string) => plan.units.find(u => u.files.includes(file))!
  const order = plan.units.map(u => u.files[0])
  assert.ok(order.indexOf('src/consts.js') < order.indexOf('src/slug.js'), `consts.js before slug.js: ${order.join(', ')}`)
  assert.deepEqual(unitOf('src/slug.js').deps, [unitOf('src/consts.js').id])
  assert.deepEqual(unitOf('src/consts.js').deps, [])
  assert.deepEqual(unitOf('src/extra.js').deps, [], 'an import between two definition files is not an edge: their units stay as they were')
  // two definition-less files that import each other are one unit
  const loop = buildPlan(index([slug], [], [], [
    { file: 'src/a.js', lang: 'javascript', lines: 2, includes: ['./b.js'] },
    { file: 'src/b.js', lang: 'javascript', lines: 2, includes: ['./a', './b.js'] },
  ]), adapterFor('js->ts').planOptions)
  const both = loop.units.find(u => u.files.includes('src/a.js'))!
  assert.deepEqual(both.files, ['src/a.js', 'src/b.js'])
  assert.equal(both.cycle, true)
  assert.equal(loop.units.length, 2)
})

test('unitScope file: a definition file that imports its own barrel is not merged with it; the barrel comes after the files it re-exports', () => {
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const a = js('src/a.js', 1, 20, 'alpha')
  const b = js('src/b.js', 1, 20, 'beta')
  const idx = index([a, b], [], [], [
    { file: 'src/a.js', includes: ['./index.js'] },
    { file: 'src/index.js', lang: 'javascript', lines: 2, includes: ['./a.js', './b.js'] },
  ])
  const plan = buildPlan(idx, adapterFor('js->ts').planOptions)
  const unitOf = (file: string) => plan.units.find(u => u.files.includes(file))!
  assert.equal(plan.units.length, 3, `three units: ${plan.units.map(u => u.files.join('+')).join(', ')}`)
  for (const u of plan.units) {
    assert.equal(u.cycle, false, `${u.id} is not a cycle unit`)
    assert.equal(u.files.length, 1, `${u.id} holds one file`)
  }
  const order = plan.units.map(u => u.files[0])
  assert.ok(order.indexOf('src/index.js') > order.indexOf('src/a.js'), `index after a: ${order.join(', ')}`)
  assert.ok(order.indexOf('src/index.js') > order.indexOf('src/b.js'), `index after b: ${order.join(', ')}`)
  assert.deepEqual(unitOf('src/index.js').deps, [unitOf('src/a.js').id, unitOf('src/b.js').id].sort())
  assert.ok(!unitOf('src/a.js').deps.includes(unitOf('src/index.js').id), 'a.js does not depend on the barrel it imports')
  assert.deepEqual(unitOf('src/a.js').deps, [])
  assert.deepEqual(unitOf('src/b.js').deps, [])
  // many files importing the root barrel: still one unit per file and no cycle
  const many = Array.from({ length: 6 }, (_, i) => js(`src/m${i}.js`, 1, 10, `m${i}`))
  const wide = buildPlan(index(many, [], [], [
    ...many.map(d => ({ file: d.file, includes: ['./index.js'] })),
    { file: 'src/index.js', lang: 'javascript' as const, lines: 6, includes: many.map(d => `./${d.file.slice(4)}`) },
  ]), adapterFor('js->ts').planOptions)
  assert.equal(wide.units.length, 7)
  assert.ok(wide.units.every(u => !u.cycle && u.files.length === 1))
  assert.equal(wide.units[wide.units.length - 1]!.files[0], 'src/index.js', 'the barrel comes last')
})

test('the js->ts plan leaves tool configuration files out (no unit, no definitions) and the design says how many stay JavaScript', () => {
  for (const name of ['jest.config.js', 'webpack.prod.config.js', 'webpack.config.prod.js', 'webpack.config.dev.js', 'karma.conf.js', 'wdio.conf.js', 'protractor.conf.js', 'nightwatch.conf.js', 'vite.config.mjs', 'babel.config.cjs', 'eslint.config.js', 'tailwind.config.js', '.eslintrc.js', '.prettierrc.cjs', '.mocharc.mjs', 'Gruntfile.js', 'gulpfile.js', 'gulpfile.mjs', 'gulpfile.cjs']) {
    assert.ok(TOOL_CONFIG.some(p => p.test(name)), `${name} is tool configuration`)
  }
  for (const name of ['config.js', 'index.js', 'configure.js', 'rc.js', 'src.js', 'app.config.ts', '.eslintrc.json', 'gulpfile.ts']) {
    assert.ok(!TOOL_CONFIG.some(p => p.test(name)), `${name} is not tool configuration`)
  }
  const js = (file: string, start: number, lines: number, name: string): Definition => def(file, start, lines, name, { lang: 'javascript' })
  const slug = js('src/slug.js', 1, 30, 'slugify')
  const config = js('webpack.config.js', 1, 8, 'config')
  const idx = index([slug, config], [[config, slug]], [], [
    { file: 'jest.config.js', lang: 'javascript', lines: 4 },
    { file: 'src/index.js', lang: 'javascript', lines: 2, includes: ['./slug.js'] },
  ])
  const opts = adapterFor('js->ts').planOptions
  for (const roots of [undefined, ['.'], ['./']]) {
    const plan = buildPlan(idx, { ...opts, ...(roots === undefined ? {} : { roots }) })
    assert.deepEqual(plan.units.map(u => u.files[0]), ['src/slug.js', 'src/index.js'], `no unit for a tool configuration file (roots ${String(roots)})`)
    assert.ok(!plan.units.some(u => u.defs.includes(config.id)), 'the definitions of an excluded file are not planned')
    assert.equal(plan.stats.definitions, 1)
    assert.deepEqual(plan.excluded, ['jest.config.js', 'webpack.config.js'])
  }
  // without the exclusion both would be units (the rule for definition-less files)
  assert.equal(buildPlan(idx, { unitScope: 'file', skeletons: false, langs: ['javascript'] }).units.length, 4)
  const plan = buildPlan(idx, opts)
  const md = renderDesign(draftDesign({ id: 'c1', adapter: adapterFor('js->ts'), index: idx, plan, workspacePaths: ['package-lock.json'], tier: null, toolchain: null, liveVerified: false }))
  assert.ok(md.includes('2 tool configuration files stay JavaScript and are not translated, because their tools load them by those names: `jest.config.js`, `webpack.config.js`.'), md)
  const scope = md.slice(md.indexOf('## Scope'), md.indexOf('## What the index'))
  assert.ok(scope.includes('2 tool configuration files'), 'the line is in the Scope section')
  // one file, and more than three
  const one = renderDesign(draftDesign({ id: 'c1', adapter: adapterFor('js->ts'), index: idx, plan: { ...plan, excluded: ['jest.config.js'] }, workspacePaths: [], tier: null, toolchain: null, liveVerified: false }))
  assert.ok(one.includes('1 tool configuration file stays JavaScript and is not translated, because its tool loads it by that name: `jest.config.js`.'))
  const five = renderDesign(draftDesign({ id: 'c1', adapter: adapterFor('js->ts'), index: idx, plan: { ...plan, excluded: ['a.config.js', 'b.config.js', 'c.config.js', 'd.config.js', 'e.config.js'] }, workspacePaths: [], tier: null, toolchain: null, liveVerified: false }))
  assert.ok(five.includes('5 tool configuration files stay JavaScript'))
  assert.ok(five.includes('`c.config.js`, and 2 others.'))
  // nothing excluded: no line
  const none = renderDesign(draftDesign({ id: 'c1', adapter: adapterFor('js->ts'), index: idx, plan: { ...plan, excluded: [] }, workspacePaths: [], tier: null, toolchain: null, liveVerified: false }))
  assert.ok(!none.includes('tool configuration'))
  // the scaffolded tsconfig.json includes the planned source folder and no excluded root-level file
  const tsconfig = jsTsScaffold({ targetRoot: '.', sourceFiles: plan.modules.flatMap(m => m.files), existing: [] })
  assert.equal(tsconfig.length, 1)
  const include = (JSON.parse(tsconfig[0]!.text) as { include: string[] }).include
  assert.deepEqual(include, ['src/**/*'])
})

test('the real indexer records imports as written, so a definition-less index and main are ordered after what they import, and tool configuration stays out', async () => {
  const files = [
    { path: 'src/slug.js', text: 'export function slugify(s) {\n  return s.toLowerCase()\n}\n' },
    { path: 'src/page.js', text: "import { slugify } from './slug.js'\nexport function render(t) {\n  return slugify(t)\n}\n" },
    { path: 'src/index.js', text: "export * from './slug.js'\nexport { render } from './page'\n" },
    { path: 'src/main.js', text: "import './index.js'\nconst { render } = require('./page.js')\nrender('x')\n" },
    { path: 'jest.config.js', text: "module.exports = { testEnvironment: 'node' }\n" },
    { path: 'webpack.config.js', text: 'function config(env) {\n  return { mode: env }\n}\nmodule.exports = config\n' },
  ]
  for (const typescript of [null, 'auto'] as const) {
    const idx = await buildIndex(files, { treeSitter: null, typescript })
    if (typescript === 'auto') assert.ok(idx.tiers.every(t => t.label === TS_API_LABEL), `TypeScript compiler API in use: ${JSON.stringify(idx.tiers)}`)
    else assert.ok(idx.tiers.some(t => t.label === TIER_LABELS[4]), `outline scanner in use: ${JSON.stringify(idx.tiers)}`)
    const includes = new Map(idx.files.map(f => [f.file, f.includes]))
    assert.deepEqual(includes.get('src/index.js'), ['./slug.js', './page'], `re-exports as written (${String(typescript)})`)
    assert.deepEqual([...(includes.get('src/main.js') ?? [])].sort(), ['./index.js', './page.js'], `a bare import and require (${String(typescript)})`)
    const plan = buildPlan(idx, adapterFor('js->ts').planOptions)
    const order = plan.units.map(u => u.files[0])
    assert.deepEqual(order.slice(0, 2).sort(), ['src/page.js', 'src/slug.js'], `${String(typescript)}: ${order.join(', ')}`)
    const unitOf = (file: string) => plan.units.find(u => u.files.includes(file))!
    assert.deepEqual(unitOf('src/index.js').deps, [unitOf('src/page.js').id, unitOf('src/slug.js').id].sort())
    assert.ok(unitOf('src/main.js').deps.includes(unitOf('src/index.js').id))
    assert.ok(unitOf('src/main.js').deps.includes(unitOf('src/page.js').id))
    assert.ok(order.indexOf('src/main.js') > order.indexOf('src/index.js'))
    assert.equal(order.length, 4, 'no unit for jest.config.js or webpack.config.js')
    assert.deepEqual(plan.excluded, ['jest.config.js', 'webpack.config.js'])
  }
})
