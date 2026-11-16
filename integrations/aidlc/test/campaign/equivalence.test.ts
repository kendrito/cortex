/**
 * Equivalence runs that must test the translated code (S1-1, S1-2, S2-7), with real files and real
 * programs: the JavaScript to TypeScript shadow tree run by the project's own compiler and the
 * unchanged test command, the minimal tsconfig.json scaffold, and the golden harness contract the
 * engine runs and compares itself. The plans are executed here the way the host executes them
 * (`TestPlan` steps), with `tsc` from this package and Node's own test runner.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { cppRustScaffold } from '../../src/campaign/adapters/cpp-rust.js'
import { TSC_EXEC, emittedName, jsTsBuildVerdict, jsTsScaffold, jsTsTestPlan, notInProgram, tsName } from '../../src/campaign/adapters/js-ts.js'
import { pyGoScaffold } from '../../src/campaign/adapters/py-go.js'
import { adapterFor } from '../../src/campaign/adapters/registry.js'
import { NOT_IN_PROJECT, compareGolden } from '../../src/campaign/adapters/shared.js'
import type { BuildContext, CommandOutput, CommandSpec, TestPlan } from '../../src/campaign/adapters/types.js'
import { COMPILED_HARNESS_FILE, HARNESS_BASE_ENV, HARNESS_OUT_ENV, HARNESS_OUTPUT_DIRS, buildOutputHint, casesText, cppRustHarnessExample, fillExpected, harnessOutPath, harnessOutRel, isJsonLines, compareCases, compareRun, entryProblems, harnessArgv, harnessLayout, harnessPromptLines, inputsPath, inputsRel, inputsText, interpreterFor, MAX_CASES, parseCases, parseJsonValue, pythonCommand, stringifyExact, toleranceOf } from '../../src/campaign/harness.js'
import { initialFold, readyTargets } from '../../src/campaign/ledger.js'
import { inside } from '../../src/campaign/store.js'
import type { UnitState } from '../../src/contract/campaign.js'
import { packageRoot } from './helpers.js'

const TSC = join(packageRoot(), 'node_modules', 'typescript', 'bin', 'tsc')

/** A harness run as the host starts one (test helper): the fixed interpreter, the workspace root, the base environment and, for a unit, its build output folder. */
function harnessSpec(input: { workspace: string; entry: string; inputs: string; unitDir?: string }): CommandSpec {
  return {
    argv: harnessArgv(input.entry, input.inputs),
    env: { ...HARNESS_BASE_ENV, ...(input.unitDir !== undefined ? { [HARNESS_OUT_ENV]: harnessOutPath(input.workspace, input.unitDir) } : {}) },
    cwd: input.workspace, timeoutMs: 5 * 60_000, network: 'none', purpose: 'run',
  }
}
/** The null check of the capture end: a target harness that matches every case before anything is translated does not run the target. */
const matchesEverything = (r: { matched: number; total: number }): boolean => r.total > 0 && r.matched === r.total

/** Every file below a folder, workspace-relative with forward slashes (what the host lists). */
function listFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(root, path, out)
    else out.push(relative(root, path).replace(/\\/gu, '/'))
  }
  return out
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

/**
 * The environment of a child program: this suite runs under the Node test runner, which marks its
 * children with NODE_TEST_CONTEXT; a nested `node --test` would then report in the runner's
 * internal format instead of its summary lines, so the mark is removed.
 */
function childEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_TEST_CONTEXT') env[k] = v
  return env
}

/** Run one command spec; the project compiler (`npm exec ... tsc`) is this package's tsc, `npm test` is the suite command given. */
function runSpec(spec: CommandSpec, testCommand: string[]): CommandOutput {
  let argv = spec.argv
  if (argv.slice(0, TSC_EXEC.length).join(' ') === TSC_EXEC.join(' ')) argv = [process.execPath, TSC, ...argv.slice(TSC_EXEC.length)]
  else if (argv[0] === 'npm' && argv[1] === 'test') argv = testCommand
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', timeout: spec.timeoutMs, env: { ...childEnv(), ...spec.env } })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

/** The host side of a `TestPlan` (types.ts steps 1 to 5). */
function executePlan(plan: TestPlan, testCommand: string[]): { ok: boolean; why: string; out: CommandOutput | null } {
  rmSync(plan.clean, { recursive: true, force: true })
  try {
    for (const c of plan.copy) { mkdirSync(dirname(c.to), { recursive: true }); copyFileSync(c.from, c.to) }
    for (const w of plan.write) { mkdirSync(dirname(w.path), { recursive: true }); writeFileSync(w.path, w.text) }
    for (const step of plan.prepare) {
      const out = runSpec(step, testCommand)
      if (!(step.okCodes ?? [0]).includes(out.code ?? -1)) return { ok: false, why: `prepare exited ${String(out.code)}: ${out.stdout}${out.stderr}`, out }
    }
    const missing = plan.expect.find(e => !existsSync(e.path))
    if (missing !== undefined) return { ok: false, why: `Not emitted: ${missing.source}`, out: null }
    const out = runSpec(plan.run, testCommand)
    const counts = adapterFor('js->ts').parseTests(out)
    return { ok: out.code === 0 && counts.failed === 0 && counts.passed > 0, why: `${counts.passed} passed, ${counts.failed} failed`, out }
  } finally {
    rmSync(plan.clean, { recursive: true, force: true })
  }
}

const SLUG_JS = 'export function slugify(text) {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")\n}\n'
const SLUG_TS_RIGHT = 'export function slugify(text: unknown): string {\n  return String(text).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")\n}\n'
const SLUG_TS_WRONG = 'export function slugify(text: unknown): string {\n  return String(text).trim().toUpperCase()\n}\n'
const FIXTURE = {
  'package.json': JSON.stringify({ name: 'units', version: '1.0.0', type: 'module', scripts: { test: 'node --test test/slug.test.js' } }, null, 2),
  'package-lock.json': JSON.stringify({ name: 'units', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'units', version: '1.0.0' } } }),
  'src/slug.js': SLUG_JS,
  'src/index.js': 'export { slugify } from "./slug.js"\n',
  'test/slug.test.js': 'import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { slugify } from "../src/index.js"\ntest("slugify", () => { assert.equal(slugify(" Hello World "), "hello-world") })\n',
  'data/sample.json': '{"a":1}\n',
}

test('js->ts: the equivalence run tests JavaScript emitted from the translated TypeScript, never the original', { timeout: 120_000 }, () => {
  assert.ok(existsSync(TSC), `TypeScript is a devDependency of this package: ${TSC}`)
  const ws = mkdtempSync(join(tmpdir(), 'campaign-jsts-'))
  const node = [process.execPath, '--test', 'test/slug.test.js']
  try {
    write(ws, FIXTURE)
    // S2-7: no tsconfig.json in the project; the scaffold (written after approval) supplies a minimal one
    const scaffold = jsTsScaffold({ targetRoot: '.', sourceFiles: ['src/slug.js', 'src/index.js'], existing: listFiles(ws) })
    assert.deepEqual(scaffold.map(f => f.path), ['tsconfig.json'])
    const config = JSON.parse(scaffold[0]!.text) as { compilerOptions: Record<string, unknown>; include: string[] }
    assert.deepEqual(config.include, ['src/**/*'])
    assert.equal(config.compilerOptions.allowJs, true)
    assert.equal(config.compilerOptions.noEmit, true)
    assert.equal(config.compilerOptions.strict, true)
    write(ws, { 'tsconfig.json': scaffold[0]!.text })
    assert.deepEqual(jsTsScaffold({ targetRoot: '.', sourceFiles: ['src/slug.js'], existing: listFiles(ws) }), [], 'never replaces a tsconfig.json')

    // the original suite passes where it is: it loads src/slug.js
    assert.equal(spawnSync(node[0]!, node.slice(1), { cwd: ws, encoding: 'utf8', env: childEnv() }).status, 0, 'the fixture suite passes on the original JavaScript')

    // a WRONG translation: slug.ts beside the untouched slug.js
    write(ws, { 'src/slug.ts': SLUG_TS_WRONG })
    const ctx: BuildContext = { workspace: ws, sourceRoot: '.', targetRoot: '.', network: 'offline', lock: 'package-lock.json', vendor: null }
    // the build check with the scaffolded config passes (JavaScript beside TypeScript, no output)
    const check = runSpec(adapterFor('js->ts').build(ctx), node)
    assert.equal(check.code, 0, `tsc --noEmit with the scaffold: ${check.stdout}${check.stderr}`)
    assert.equal(spawnSync(node[0]!, node.slice(1), { cwd: ws, encoding: 'utf8', env: childEnv() }).status, 0, 'run in place, the suite still passes: it never loads slug.ts')
    const plan = jsTsTestPlan(ctx, listFiles(ws))
    assert.ok(inside(join(ws, '.cortex', 'aidlc', 'cache'), plan.clean), 'the shadow tree lives in the workspace cache')
    assert.ok(!plan.copy.some(c => c.from.endsWith(join('src', 'slug.js'))), 'the replaced original is never copied')
    assert.ok(plan.copy.some(c => c.from.endsWith(join('src', 'index.js'))), 'untranslated JavaScript is copied verbatim')
    assert.ok(plan.copy.some(c => c.from.endsWith(join('data', 'sample.json'))), 'fixtures travel with the tests')
    assert.deepEqual(plan.expect.map(e => e.source), ['src/slug.ts'])
    assert.deepEqual(plan.run.argv.slice(0, 3), ['npm', 'test', '--silent'], 'the unchanged test command')
    assert.equal(plan.run.cwd, join(plan.clean, 'tree'))
    assert.equal(plan.run.network, 'none')
    const wrong = executePlan(plan, node)
    assert.equal(wrong.ok, false, `a wrong translation fails equivalence: ${wrong.why}`)
    assert.match(wrong.why, /0 passed, 1 failed/u)
    assert.ok(!existsSync(plan.clean), 'the shadow tree is removed after the run')

    // the right translation passes, and a type error does not stop the emit (the build check owns it)
    write(ws, { 'src/slug.ts': SLUG_TS_RIGHT })
    const right = executePlan(jsTsTestPlan(ctx, listFiles(ws)), node)
    assert.equal(right.ok, true, `a right translation passes: ${right.why}`)
    write(ws, { 'src/slug.ts': `${SLUG_TS_RIGHT}export const broken: number = "text"\n` })
    const typed = executePlan(jsTsTestPlan(ctx, listFiles(ws)), node)
    assert.equal(typed.ok, true, `tsc exits 2 and still emits: ${typed.why}`)

    // a translated file that cannot be emitted fails the check instead of falling back to the original
    const ghost = jsTsTestPlan(ctx, [...listFiles(ws), 'src/ghost.ts'])
    const g = executePlan({ ...ghost, prepare: [] }, node)
    assert.equal(g.ok, false)
    assert.match(g.why, /^Not emitted: src\/(?:ghost|slug)\.ts$/u)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('js->ts file names: targets, emitted names, a target root that is not the workspace root', () => {
  assert.deepEqual(['a.js', 'b.mjs', 'c.cjs', 'd.jsx'].map(tsName), ['a.ts', 'b.mts', 'c.cts', 'd.tsx'])
  assert.deepEqual(['a.ts', 'b.mts', 'c.cts', 'd.tsx'].map(emittedName), ['a.js', 'b.mjs', 'c.cjs', 'd.jsx'])
  const ws = join(tmpdir(), 'campaign-ws')
  const plan = jsTsTestPlan({ workspace: ws, sourceRoot: 'web', targetRoot: 'web', network: 'offline', lock: null, vendor: null },
    ['web/package.json', 'web/src/a.js', 'web/src/a.ts', 'web/src/b.js', 'web/src/types.d.ts', 'web/node_modules/x/index.js', 'web/.cortex/aidlc/x.json', 'other/c.js', '.git/HEAD'])
  assert.deepEqual(plan.copy.map(c => relative(join(ws, 'web'), c.from).replace(/\\/gu, '/')), ['package.json', 'src/b.js', 'src/types.d.ts'])
  assert.deepEqual(plan.expect.map(e => e.source), ['web/src/a.ts'])
  const emit = JSON.parse(plan.write[0]!.text) as { files: string[]; include: string[]; compilerOptions: Record<string, unknown> }
  assert.equal(emit.files.length, 1)
  assert.deepEqual(emit.include, [])
  assert.equal(emit.compilerOptions.allowJs, false, 'untranslated JavaScript is copied, never re-emitted')
  assert.equal(emit.compilerOptions.noEmit, false)
  assert.equal(emit.compilerOptions.jsx, 'preserve')
  assert.deepEqual(plan.prepare[0]!.okCodes, [0, 2])
  assert.deepEqual(plan.prepare[0]!.argv.slice(0, TSC_EXEC.length), [...TSC_EXEC])
  assert.equal(plan.prepare[0]!.network, 'none')
  assert.equal(jsTsScaffold({ targetRoot: 'web', sourceFiles: ['web/src/a.js', 'web/main.js'], existing: ['web/package.json'] })[0]!.text.includes('"main.ts"'), true)
  assert.deepEqual(jsTsScaffold({ targetRoot: 'web', sourceFiles: ['web/src/a.js'], existing: ['web/tsconfig.json'] }), [])
  assert.equal(jsTsTestPlan({ workspace: ws, sourceRoot: '.', targetRoot: '.', network: 'offline', lock: null, vendor: null }, ['src/a.js']).prepare.length, 0, 'nothing translated: nothing to emit')
  assert.equal(emit.compilerOptions.noResolve, true, 'each listed file is emitted on its own')

  // emit: only ready files are emitted; a held-back .ts is neither emitted nor copied and its original runs
  const listed = ['web/package.json', 'web/src/a.js', 'web/src/a.ts', 'web/src/b.js', 'web/src/b.ts', 'web/src/own.ts', 'web/src/c.js']
  const ready = jsTsTestPlan({ workspace: ws, sourceRoot: 'web', targetRoot: 'web', network: 'offline', lock: null, vendor: null }, listed, ['web/src/a.ts', 'web\\src\\c.ts', 'other/d.ts'])
  assert.deepEqual(ready.copy.map(c => relative(join(ws, 'web'), c.from).replace(/\\/gu, '/')), ['package.json', 'src/b.js'], 'b.ts held back: its original b.js is copied, b.ts is not')
  assert.deepEqual(ready.expect.map(e => e.source), ['web/src/a.ts', 'web/src/own.ts', 'web/src/c.ts'], 'ready, the project own TypeScript, and a ready file that does not exist')
  assert.deepEqual((JSON.parse(ready.write[0]!.text) as { files: string[] }).files.map(f => f.slice(f.lastIndexOf('/') + 1)), ['a.ts', 'own.ts'])
  const none = jsTsTestPlan({ workspace: ws, sourceRoot: '.', targetRoot: '.', network: 'offline', lock: null, vendor: null }, ['package.json', 'src/a.js', 'src/a.ts'], [])
  assert.deepEqual([none.prepare.length, none.expect.length], [0, 0], 'nothing ready: nothing emitted')
  assert.deepEqual(none.copy.map(c => relative(ws, c.from).replace(/\\/gu, '/')), ['package.json', 'src/a.js'])
})

test('readyTargets: a file is ready when every body unit writing it is verified; skeletons never make it ready', () => {
  const units = [
    { id: 'a::(skeleton)', kind: 'skeleton' as const, files: ['src/a.js', 'src/b.js'] },
    { id: 'a::a.js', kind: 'body' as const, files: ['src/a.js'] },
    { id: 'b::b.js', kind: 'body' as const, files: ['src/b.js'] },
    { id: 'c::one', kind: 'body' as const, files: ['src/c.js'] },
    { id: 'c::two', kind: 'body' as const, files: ['src/c.js'] },
    { id: 'd::d.js', kind: 'body' as const, files: ['src/d.js'] },
  ]
  const fold = initialFold(units.map(u => u.id), '2026-11-14T00:00:00Z')
  const set = (id: string, state: UnitState): void => { fold.units.get(id)!.state = state }
  set('a::(skeleton)', 'verified')
  set('b::b.js', 'parked')
  set('c::one', 'verified')
  set('c::two', 'translating')
  set('d::d.js', 'integrated')
  const targetOf = (u: { files: string[] }): string[] => u.files.map(tsName)
  assert.deepEqual(readyTargets({ units }, fold, targetOf, null), ['src/d.ts'])
  assert.deepEqual(readyTargets({ units }, fold, targetOf, 'a::a.js'), ['src/a.ts', 'src/d.ts'], 'the unit under check')
  assert.deepEqual(readyTargets({ units }, fold, targetOf, 'c::two'), ['src/c.ts', 'src/d.ts'])
  set('c::two', 'verified')
  assert.deepEqual(readyTargets({ units }, fold, targetOf, null), ['src/c.ts', 'src/d.ts'])
  assert.deepEqual(readyTargets({ units }, null, targetOf, 'b::b.js'), ['src/b.ts'], 'no fold: everything queued')
})

const UNITS_FIXTURE = {
  'package.json': JSON.stringify({ name: 'units', version: '1.0.0', type: 'module', scripts: { test: 'node --test test/units.test.js' } }, null, 2),
  'src/a.js': 'import { shout } from "./b.js"\nexport function double(n) {\n  return n * 2\n}\nexport function loud(n) {\n  return shout(String(double(n)))\n}\n',
  'src/b.js': 'export function shout(s) {\n  return String(s).toUpperCase() + "!"\n}\n',
  'src/index.js': 'export { double, loud } from "./a.js"\nexport { shout } from "./b.js"\n',
  'test/units.test.js': 'import { test } from "node:test"\nimport assert from "node:assert/strict"\nimport { double, loud, shout } from "../src/index.js"\ntest("double", () => { assert.equal(double(2), 4) })\ntest("shout", () => { assert.equal(shout("hi"), "HI!") })\ntest("loud", () => { assert.equal(loud(2), "4!") })\n',
}
const A_TS_RIGHT = 'import { shout } from "./b.js"\nexport function double(n: number): number {\n  return n * 2\n}\nexport function loud(n: number): string {\n  return shout(String(double(n)))\n}\n'
const A_TS_WRONG = 'import { shout } from "./b.js"\nexport function double(n: number): number {\n  return n * 3\n}\nexport function loud(n: number): string {\n  return shout(String(double(n)))\n}\n'
const B_TS_STUB = 'export function shout(s: unknown): string {\n  throw new Error("not translated yet: " + String(s))\n}\n'

test('js->ts emit set: an unfinished or parked unit never fails the check of another; the unit under check still does', { timeout: 120_000 }, () => {
  assert.ok(existsSync(TSC), `TypeScript is a devDependency of this package: ${TSC}`)
  const ws = mkdtempSync(join(tmpdir(), 'campaign-emit-'))
  const node = [process.execPath, '--test', 'test/units.test.js']
  try {
    write(ws, UNITS_FIXTURE)
    write(ws, { 'tsconfig.json': jsTsScaffold({ targetRoot: '.', sourceFiles: ['src/a.js', 'src/b.js', 'src/index.js'], existing: listFiles(ws) })[0]!.text })
    const ctx: BuildContext = { workspace: ws, sourceRoot: '.', targetRoot: '.', network: 'offline', lock: null, vendor: null }
    // module B has a wrong stub .ts beside its original (a skeleton or an unfinished unit); A is translated right
    write(ws, { 'src/a.ts': A_TS_RIGHT, 'src/b.ts': B_TS_STUB })

    // without an emit set the stub is emitted and fails every test that touches B (the old behaviour)
    const all = executePlan(jsTsTestPlan(ctx, listFiles(ws)), node)
    assert.equal(all.ok, false, `every .ts emitted: the stub fails the suite: ${all.why}`)

    // A under check with emit = [src/a.ts]: B runs its original, and A.ts importing b.js never pulls b.ts in
    const onlyA = jsTsTestPlan(ctx, listFiles(ws), ['src/a.ts'])
    assert.ok(onlyA.copy.some(c => c.from.endsWith(join('src', 'b.js'))), 'the original of a held-back file is copied')
    assert.ok(!onlyA.copy.some(c => c.from.endsWith(join('src', 'b.ts'))))
    const a = executePlan(onlyA, node)
    assert.equal(a.ok, true, `A passes with B held back: ${a.why}`)
    assert.match(a.why, /^3 passed, 0 failed$/u)

    // the same through the ledger: B is parked with its wrong leftover .ts, a skeleton unit wrote both files
    const plan = { units: [
      { id: 'a::(skeleton)', kind: 'skeleton' as const, files: ['src/a.js', 'src/b.js'] },
      { id: 'b::b.js', kind: 'body' as const, files: ['src/b.js'] },
      { id: 'a::a.js', kind: 'body' as const, files: ['src/a.js'] },
    ] }
    const fold = initialFold(plan.units.map(u => u.id), '2026-11-14T00:00:00Z')
    fold.units.get('a::(skeleton)')!.state = 'verified'
    fold.units.get('b::b.js')!.state = 'parked'
    const targetOf = (u: { files: string[] }): string[] => u.files.map(tsName)
    const emit = readyTargets(plan, fold, targetOf, 'a::a.js')
    assert.deepEqual(emit, ['src/a.ts'])
    const parked = executePlan(jsTsTestPlan(ctx, listFiles(ws), emit), node)
    assert.equal(parked.ok, true, `a parked unit leftover .ts does not fail A: ${parked.why}`)

    // the unit under check: its own wrong .ts still fails
    write(ws, { 'src/a.ts': A_TS_WRONG })
    const wrong = executePlan(jsTsTestPlan(ctx, listFiles(ws), readyTargets(plan, fold, targetOf, 'a::a.js')), node)
    assert.equal(wrong.ok, false, `a wrong translation under check fails: ${wrong.why}`)
    assert.match(wrong.why, /^1 passed, 2 failed$/u)

    // a ready file that was never written fails instead of running its original
    const ghost = executePlan(jsTsTestPlan(ctx, listFiles(ws), ['src/index.ts']), node)
    assert.equal(ghost.ok, false)
    assert.equal(ghost.why, 'Not emitted: src/index.ts')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('golden harness: the engine runs the target entry itself and computes matched and total', { timeout: 60_000 }, () => {
  const ws = mkdtempSync(join(tmpdir(), 'campaign-harness-'))
  const layout = harnessLayout('.cortex/aidlc/campaigns/c1', 'geom_mid~abc')
  const compare = adapterFor('py->go').compare
  try {
    const cases = [{ input: [1, 3], expected: 2 }, { input: [0, 0], expected: 0 }, { input: [-1, 1], expected: -0 }]
    write(ws, { [layout.cases]: `${cases.map(c => stringifyExact(c)).join('\n')}\n` })
    const parsed = parseCases(readFileSync(join(ws, layout.cases), 'utf8'))
    assert.deepEqual(parsed.problems, [])
    assert.equal(parsed.cases.length, 3, 'the host counts the pairs; no model reports them')
    assert.ok(Object.is(parsed.cases[2]!.expected, -0), 'the sign of zero survives the cases file')
    const inputs = inputsPath(ws, 'geom_mid~abc', 'target')
    assert.ok(inside(join(ws, '.cortex', 'aidlc', 'cache'), inputs))
    write(ws, { [relative(ws, inputs)]: inputsText(parsed.cases) })
    assert.ok(!readFileSync(inputs, 'utf8').includes('expected'), 'the inputs file carries no expected values')

    const run = (body: string): ReturnType<typeof compareRun> => {
      write(ws, { [`${layout.harness}target.mjs`]: body })
      const spec = harnessSpec({ workspace: ws, entry: `${layout.harness}target.mjs`, inputs })
      assert.deepEqual(spec.argv, ['node', `${layout.harness}target.mjs`, inputs])
      assert.equal(spec.network, 'none')
      const r = spawnSync(process.execPath, spec.argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', env: { ...childEnv(), ...spec.env } })
      return compareRun(compare, parsed.cases, { code: r.status, stdout: r.stdout, stderr: r.stderr })
    }
    const reader = 'import { readFileSync } from "node:fs"\nconst lines = readFileSync(process.argv[2], "utf8").split("\\n").filter(Boolean)\n'
    const good = run(`${reader}for (const l of lines) { const [a, b] = JSON.parse(l); const m = (a + b) / 2; console.log(Object.is(m, -0) || (m === 0 && a < 0) ? "-0.0" : JSON.stringify(m)) }\n`)
    assert.deepEqual([good.ok, good.matched, good.total, good.problems], [true, 3, 3, []])

    const bad = run(`${reader}for (const l of lines) { const [a, b] = JSON.parse(l); console.log(JSON.stringify((a + b) / 2 + 0)) }\n`)
    assert.equal(bad.ok, false, 'a harness that prints a wrong value fails')
    assert.equal(bad.matched, 2)
    assert.deepEqual(bad.mismatches, [{ input: '[-1,1]', expected: '-0.0', got: '0' }])

    const short = run(`${reader}console.log("2")\n`)
    assert.deepEqual([short.ok, short.matched, short.total], [false, 1, 3], 'missing output lines are mismatches')
    const chatty = run(`${reader}console.log("starting"); for (const l of lines) console.log("0")\n`)
    assert.equal(chatty.ok, false)
    const crash = run('process.exit(3)\n')
    assert.deepEqual(crash.problems, ['The harness exited with 3'])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('golden harness: nothing written is total 0 and never a pass; a target entry may not read the goldens', () => {
  const layout = harnessLayout('.cortex/aidlc/campaigns/c1', 'u1')
  assert.deepEqual(layout, { golden: '.cortex/aidlc/campaigns/c1/golden/u1/', harness: '.cortex/aidlc/campaigns/c1/harness/u1/', cases: '.cortex/aidlc/campaigns/c1/golden/u1/cases.jsonl' })
  const none = parseCases('')
  assert.equal(none.cases.length, 0, 'a test author that reports pairs without writing them yields total 0')
  assert.deepEqual(none.problems, ['cases.jsonl has no cases'])
  const zero = compareRun(compareGolden, [], { code: 0, stdout: '', stderr: '' })
  assert.deepEqual([zero.ok, zero.matched, zero.total], [false, 0, 0], '0 of 0 is not a pass')
  const broken = parseCases('{"input": 1, "expected": 2}\nnot json\n{"input": 3}\n{"expected": 4}\n')
  assert.equal(broken.cases.length, 2)
  assert.equal(broken.bad, 2)
  assert.deepEqual(parseCases(null).problems, ['cases.jsonl has no cases'], 'a missing cases file reads as no cases')
  assert.deepEqual(broken.problems, ['line 2: not JSON', 'line 4: needs an "input" field (and "expected", unless the engine fills it in)'])
  // R4-4: a line may leave "expected" out; parseCases reports which lines, and such a case never matches until filled
  assert.deepEqual(broken.unfilled, [3], 'the line numbers without an expected value')
  assert.deepEqual([broken.cases[0]!.unfilled, broken.cases[0]!.expectedText, broken.cases[1]!.unfilled, broken.cases[1]!.expected], [undefined, '2', true, undefined])
  const open = compareRun(compareGolden, broken.cases, { code: 0, stdout: '2\nnull\n', stderr: '' })
  assert.deepEqual([open.ok, open.matched, open.total], [false, 1, 2], 'an unfilled case is never a match, whatever the harness prints')
  assert.match(open.mismatches[0]!.expected, /never filled in/u)
  const undef = compareRun(compareGolden, broken.cases, { code: 0, stdout: '2\n', stderr: '' })
  assert.equal(undef.matched, 1, 'nor when the harness prints nothing for it')
  // the engine fills from its own source run: the output text is kept as printed
  const filled = fillExpected(broken.cases, '2\r\n18446744073709551615\n')
  assert.deepEqual([filled.filled, filled.problems], [1, []])
  assert.deepEqual([filled.cases[1]!.expected, filled.cases[1]!.expectedText, filled.cases[1]!.unfilled, filled.cases[1]!.inputText], [18446744073709551615n, '18446744073709551615', undefined, '3'])
  assert.equal(filled.cases[0], broken.cases[0], 'a case that had a value keeps it')
  assert.equal(casesText(filled.cases), '{"input": 1, "expected": 2}\n{"input": 3, "expected": 18446744073709551615}\n')
  assert.equal(casesText(broken.cases), '{"input": 1, "expected": 2}\n{"input": 3}\n', 'an unfilled case is written with its input alone')
  const again = parseCases(casesText(filled.cases))
  assert.deepEqual([again.unfilled, again.problems, again.cases.length], [[], [], 2])
  assert.deepEqual(compareRun(compareGolden, again.cases, { code: 0, stdout: '2\n18446744073709551615\n', stderr: '' }).ok, true)
  const short = fillExpected(broken.cases, '2\n')
  assert.deepEqual([short.filled, short.cases[1]!.unfilled], [0, true])
  assert.match(short.problems[0] ?? '', /printed 1 line for 2 inputs/u)
  const noise = fillExpected(broken.cases, '2\nstarting up\n')
  assert.deepEqual([noise.filled, noise.cases[1]!.unfilled], [0, true])
  assert.match(noise.problems[0] ?? '', /output for input 2 is not JSON: starting up/u)
  assert.deepEqual(fillExpected([broken.cases[0]!], 'anything\nat all\n'), { cases: [broken.cases[0]!], filled: 0, problems: [] }, 'nothing to fill: nothing judged here')
  // R4-11 b: a data file of JSON lines is never refused for what its values say; code still is
  assert.equal(isJsonLines('"golden"\n["cases.jsonl", "../golden/u1"]\n\n{"path": "golden/u1/cases.jsonl"}\n-0.0\nNaN\n'), true)
  assert.equal(isJsonLines(''), false, 'an empty file is not data')
  assert.equal(isJsonLines('"golden"\nopen("golden/u1/cases.jsonl")\n'), false, 'one line of code makes it code')
  assert.equal(entryProblems('"golden"\n["cases.jsonl"]\n"../golden/"\n', layout, 'target'), null, 'an inputs file whose values name the goldens refuses nothing')
  assert.match(entryProblems('"golden"\nprint(open("../golden/u1/cases.jsonl").read())\n', layout, 'target') ?? '', /reads the golden folder/u, 'a JSON first line does not hide code')
  assert.equal(parseCases('{"input":1,"expected":1}\n{"input":2,"expected":2}\n', 1).problems.at(-1), 'more than 1 cases')
  assert.match(entryProblems('const data = readFileSync(".cortex/aidlc/campaigns/c1/golden/u1/cases.jsonl")', layout, 'target') ?? '', /reads the golden folder/u)
  assert.match(entryProblems('open(os.path.join("golden", "u1", "x"))', layout, 'target') ?? '', /reads the golden folder/u)
  assert.equal(entryProblems('const data = readFileSync(process.argv[2])', layout, 'target'), null)
  // only path-like uses are refused: a module or a comment that names golden is fine
  assert.equal(entryProblems('import { ratio } from "../../src/golden.js"\n// the golden ratio, from the module under test\nconsole.log(ratio)\n', layout, 'target'), null, 'a target harness importing src/golden.js is accepted')
  assert.equal(entryProblems('from goldenratio import phi\nimport golden_mean\n', layout, 'target'), null)
  assert.match(entryProblems('const dir = path.join(here, "..", "golden")', layout, 'target') ?? '', /reads the golden folder/u)
  assert.match(entryProblems('readdirSync(`${root}/golden/`)', layout, 'target') ?? '', /reads the golden folder/u)
  assert.match(entryProblems('open("../golden/u2/cases.json")', layout, 'target') ?? '', /reads the golden folder/u)
  assert.match(entryProblems('for l in open("cases.jsonl"): print(l)', layout, 'source') ?? '', /The source harness reads the golden folder/u, 'a source entry may not read the expected values either')
  assert.equal(entryProblems('import sys, json\nfor l in open(sys.argv[1]): print(json.dumps(mid(*json.loads(l))))\n', layout, 'source'), null)
  assert.throws(() => harnessArgv(`${layout.harness}target.sh`, 'i'), /\.py, \.js, \.mjs or \.cjs/u)
  // what Python writes: NaN, Infinity, -0.0
  assert.ok(Number.isNaN(parseJsonValue('NaN') as number))
  assert.deepEqual(parseJsonValue('{"a": [Infinity, -Infinity], "s": "NaN inside a string"}'), { a: [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY], s: 'NaN inside a string' })
  assert.ok(Object.is(parseJsonValue('-0.0'), -0))
  assert.equal(stringifyExact({ x: -0, y: [Number.NaN, 1.5] }), '{"x":-0.0,"y":[NaN,1.5]}')
  const nan = compareRun(compareGolden, [{ input: 1, expected: Number.NaN }], { code: 0, stdout: 'NaN\n', stderr: '' })
  assert.equal(nan.ok, true)
})

test('golden harness: one contract, the helpers the engine runs (R2-11)', () => {
  assert.equal(MAX_CASES, 5_000)
  assert.equal(interpreterFor('h/u1/source.py'), 'python')
  assert.equal(interpreterFor('h/u1/target.MJS'), 'node')
  assert.equal(interpreterFor('h/u1/target.cjs'), 'node')
  assert.equal(interpreterFor('h/u1/target.sh'), null)
  assert.equal(interpreterFor('h/u1/target'), null)
  assert.deepEqual(harnessArgv('h/u1/source.py', 'in.jsonl'), ['python', '-B', 'h/u1/source.py', 'in.jsonl'], 'Python leaves no bytecode in the hashed harness folder')
  assert.deepEqual(harnessArgv('h/u1/target.cjs', 'in.jsonl'), ['node', 'h/u1/target.cjs', 'in.jsonl'])
  // R3-7: the harness starts Python the way this computer has it
  const found = (...names: string[]): { present: { name: string; version: null }[] } => ({ present: names.map(name => ({ name, version: null })) })
  assert.deepEqual(pythonCommand(found('go', 'python', 'python3', 'py')), ['python'])
  assert.deepEqual(pythonCommand(found('go', 'python3', 'py')), ['python3'], 'macOS and Linux')
  assert.deepEqual(pythonCommand(found('go', 'py')), ['py', '-3'], 'a Windows computer with the launcher only')
  assert.deepEqual(pythonCommand(found('go')), ['python'])
  assert.deepEqual(pythonCommand(null), ['python'])
  assert.deepEqual(harnessArgv('h/u1/source.py', 'in.jsonl', pythonCommand(found('python3'))), ['python3', '-B', 'h/u1/source.py', 'in.jsonl'])
  assert.deepEqual(harnessArgv('h/u1/source.py', 'in.jsonl', pythonCommand(found('py'))), ['py', '-3', '-B', 'h/u1/source.py', 'in.jsonl'])
  assert.deepEqual(harnessArgv('h/u1/source.py', 'in.jsonl', []), ['python', '-B', 'h/u1/source.py', 'in.jsonl'])
  assert.deepEqual(harnessArgv('h/u1/target.mjs', 'in.jsonl', ['py', '-3']), ['node', 'h/u1/target.mjs', 'in.jsonl'], 'a Node entry ignores it')
  const ws = join(tmpdir(), 'ws-contract')
  assert.equal(inputsRel('u1~ab', 'target'), '.cortex/aidlc/cache/harness/u1~ab/target.inputs.jsonl')
  assert.equal(relative(ws, inputsPath(ws, 'u1~ab', 'target')).replace(/\\/gu, '/'), inputsRel('u1~ab', 'target'), 'the relative and the absolute inputs file are the same file')
  assert.equal(toleranceOf('exact'), 0)
  assert.ok(toleranceOf('intent') > 0)

  const adapter = adapterFor('py->go')
  const cases = [{ input: [1, 3], expected: 2 }, { input: [-1, 1], expected: -0 }]
  assert.deepEqual(compareCases(adapter, cases, '2\n-0.0\n', 0), { matched: 2, total: 2, first: null })
  const wrong = compareCases(adapter, cases, '2\n0\n', 0)
  assert.deepEqual([wrong.matched, wrong.total, wrong.first?.input, wrong.first?.got], [1, 2, '[-1,1]', '0'], 'exact policy: the sign of zero counts')
  assert.deepEqual(compareCases(adapter, cases, '2\n0\n', toleranceOf('intent')), { matched: 2, total: 2, first: null }, 'intent policy: within the tolerance')
  const extra = compareCases(adapter, cases, '2\n-0.0\n2\n', 0)
  assert.deepEqual(extra, { matched: 1, total: 2, first: { input: 'the whole inputs file', expected: '2 output lines', got: '3 output lines' } }, 'an extra line is never a full match')
  const text = compareCases(adapter, cases, 'hello\n-0.0\n', 0)
  assert.equal(text.matched, 1)
  assert.match(text.first?.got ?? '', /^not JSON: hello$/u, 'a line that is not JSON is a mismatch, not a text match')
  const none = compareCases(adapter, [], '', 0)
  assert.deepEqual([none.matched, none.total, none.first === null], [0, 0, false], '0 of 0 always carries a first problem')


  const prompt = harnessPromptLines(harnessLayout('.cortex/aidlc/campaigns/c1', 'u1'), ['src/mid.rs']).join('\n')
  assert.match(prompt, /\.cortex\/aidlc\/campaigns\/c1\/golden\/u1\/cases\.jsonl: one JSON object per line/u)
  assert.match(prompt, /path of an INPUTS file as its only argument/u)
  assert.match(prompt, /TRANSLATED unit in src\/mid\.rs, never the source/u, "the target entry runs the translation, never the source")
  assert.doesNotMatch(prompt, /cases file as its only argument/u)
  // every rule the engine enforces is stated (a2-r2 item 3)
  assert.match(prompt, /At most 5,000 cases; more fails the capture/u, "the case limit parseCases enforces")
  assert.match(prompt, /harness folder holds source text only: a compiled module in it .+ is refused/u, "compiled modules are refused")
  assert.match(prompt, /both harnesses print exactly \{"error": true\} for it, with no message text, and that is its "expected" value/u, "one language-neutral error encoding")
  assert.match(prompt, /exactly as written in the cases file/u)
  assert.match(prompt, /Integers beyond 2\^53 .+ compared exactly.+BigInt/u)
  assert.ok(COMPILED_HARNESS_FILE.test('h/u1/mid.cpython-312.pyc'))
  assert.ok(COMPILED_HARNESS_FILE.test('h/u1/addon.NODE'))
  assert.equal(COMPILED_HARNESS_FILE.test('h/u1/source.py'), false)
  // the error encoding compares as one value whatever the language printed around it
  assert.deepEqual(compareCases(adapter, [{ input: [1, 0], expected: { error: true } }], '{"error":true}\n', 0), { matched: 1, total: 1, first: null })
  assert.equal(compareCases(adapter, [{ input: [1, 0], expected: { error: true } }], '{"error": "division by zero"}\n', 0).matched, 0, "a message text never matches the encoding")
})

test('golden harness: each input reaches the inputs file as written, byte for byte (a2-r2 item 1)', { timeout: 60_000 }, () => {
  const lines = [
    '{"input": 18446744073709551615, "expected": 1}',
    '{"input": -9223372036854775808, "expected": 2}',
    '{"input": 1.0, "expected": 3}',
    '{"input": [2.50, 1e400], "expected": 4}',
    '{"expected": 5, "input": {"s": "a, ]} \\"x\\" {", "n": 1.0}}',
  ]
  const parsed = parseCases(`${lines.join('\n')}\n`)
  assert.deepEqual([parsed.problems, parsed.bad, parsed.cases.length], [[], 0, 5])
  assert.equal(parsed.cases[0]!.input, 18446744073709551615n, "u64 max is read exactly")
  assert.equal(parsed.cases[1]!.input, -9223372036854775808n, "i64 min is read exactly")
  const written = ['18446744073709551615', '-9223372036854775808', '1.0', '[2.50, 1e400]', '{"s": "a, ]} \\"x\\" {", "n": 1.0}']
  assert.equal(inputsText(parsed.cases), `${written.join('\n')}\n`, "no JavaScript round trip: digits, float typing and spacing are kept")
  assert.equal(inputsText([{ input: [1, -0], expected: 0 }]), '[1,-0.0]\n', "a case built in code is written exactly")
  // a duplicate top-level key is ambiguous (JSON.parse keeps the last one): a bad line
  const dup = parseCases('{"input": 1, "input": 2, "expected": 3}\n{"input": 1, "expected": 1, "expected": 2}\n{"input": 7, "expected": 7}\n')
  assert.deepEqual([dup.cases.length, dup.bad, dup.problems], [1, 2, ['line 1: a field appears twice', 'line 2: a field appears twice']])
  assert.equal(dup.cases[0]!.inputText, '7')
  // a carriage return between tokens is whitespace; it never splits the input line
  assert.equal(parseCases('{"input": [1,\r2], "expected": 3}\n').cases[0]!.inputText, '[1, 2]')

  const ws = mkdtempSync(join(tmpdir(), 'campaign-inputs-'))
  try {
    const inputs = join(ws, 'inputs.jsonl')
    writeFileSync(inputs, inputsText(parsed.cases))
    assert.equal(readFileSync(inputs, 'utf8'), `${written.join('\n')}\n`)
    // a real Node reader sees the literals as written (source text access, as the prompt tells it to read big integers)
    const nodeReader = 'import { readFileSync } from "node:fs"\nfor (const l of readFileSync(process.argv[2], "utf8").split("\\n").filter(Boolean)) {\n  const seen = []\n  JSON.parse(l, (k, v, ctx) => { if (typeof v === "number") seen.push(ctx.source); return v })\n  console.log(JSON.stringify(seen))\n}\n'
    writeFileSync(join(ws, 'reader.mjs'), nodeReader)
    const node = spawnSync(process.execPath, [join(ws, 'reader.mjs'), inputs], { encoding: 'utf8', env: childEnv() })
    assert.equal(node.status, 0, node.stderr)
    assert.deepEqual(node.stdout.trim().split(/\r?\n/u), ['["18446744073709551615"]', '["-9223372036854775808"]', '["1.0"]', '["2.50","1e400"]', '["1.0"]'])
    // and a real Python reader gets ints for the integers and floats for 1.0 (run when Python is installed)
    const probe = spawnSync('python', ['-I', '-c', 'print(1)'], { encoding: 'utf8' })
    if (probe.status === 0 && probe.stdout.trim() === '1') {
      writeFileSync(join(ws, 'reader.py'), 'import sys, json\nfor l in open(sys.argv[1]):\n    v = json.loads(l)\n    if isinstance(v, list): print("list", " ".join(type(x).__name__ + ":" + repr(x) for x in v))\n    elif isinstance(v, dict): print("dict", type(v["n"]).__name__)\n    else: print(type(v).__name__ + ":" + repr(v))\n')
      const py = spawnSync('python', ['-I', '-B', join(ws, 'reader.py'), inputs], { encoding: 'utf8' })
      assert.equal(py.status, 0, py.stderr)
      assert.deepEqual(py.stdout.trim().split(/\r?\n/u), ['int:18446744073709551615', 'int:-9223372036854775808', 'float:1.0', 'list float:2.5 float:inf', 'dict float'])
    }
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('golden harness: integers beyond 2^53 compare exactly (a2-r2 item 2)', () => {
  assert.deepEqual(parseJsonValue('[9007199254740993, 9007199254740991, 1e20, -0, 2.5]'), [9007199254740993n, 9007199254740991, 1e20, -0, 2.5])
  const withWords = parseJsonValue('[NaN, 18446744073709551615, -Infinity]') as unknown[]
  assert.ok(Number.isNaN(withWords[0] as number))
  assert.deepEqual(withWords.slice(1), [18446744073709551615n, Number.NEGATIVE_INFINITY], "the bare-word path keeps big integers too")
  assert.equal(stringifyExact({ a: [18446744073709551615n, -0] }), '{"a":[18446744073709551615,-0.0]}')

  // off by one in 64-bit arithmetic: a Number would call these equal
  const off = compareGolden(parseJsonValue('9007199254740993'), parseJsonValue('9007199254740992'))
  assert.deepEqual([off.equal, off.expected, off.got], [false, '9007199254740993', '9007199254740992'])
  assert.equal(compareGolden(18446744073709551615n, parseJsonValue('18446744073709551615')).equal, true, "u64 max matches itself")
  assert.equal(compareGolden(2n ** 60n, 2 ** 60).equal, true, "an integer Number of the same value")
  assert.equal(compareGolden(10n ** 20n, 1.5).equal, false)
  assert.equal(compareGolden(10n ** 20n, Number.POSITIVE_INFINITY).equal, false)
  assert.equal(compareGolden(9007199254740993n, 9007199254740992n, 1e-9).equal, true, "a tolerance compares as Numbers")
  const nested = compareGolden({ v: [1n << 64n] }, { v: ['18446744073709551616'] })
  assert.deepEqual([nested.equal, nested.path, nested.expected, nested.got], [false, '$.v[0]', '18446744073709551616', '"18446744073709551616"'], "a string is not the integer")

  const adapter = adapterFor('cpp->rust')
  const cases = parseCases('{"input": [9007199254740992, 1], "expected": 9007199254740993}\n{"input": [0, 0], "expected": 18446744073709551615}\n').cases
  const run = compareCases(adapter, cases, '9007199254740992\n18446744073709551615\n', 0)
  assert.deepEqual(run, { matched: 1, total: 2, first: { input: '[9007199254740992, 1]', expected: '9007199254740993', got: '9007199254740992' } }, "the mismatch shows the full digits")
  assert.deepEqual(compareCases(adapter, cases, '9007199254740993\n18446744073709551615\n', 0), { matched: 2, total: 2, first: null })
})

test('golden harness: an echo or a source-calling target harness never passes; an honest one does', { timeout: 60_000 }, () => {
  const ws = mkdtempSync(join(tmpdir(), 'campaign-null-'))
  const layout = harnessLayout('.cortex/aidlc/campaigns/c1', 'mid~1')
  const adapter = adapterFor('py->go')
  try {
    write(ws, { 'src/mid.mjs': 'export function mid(a, b) { return (a + b) / 2 }\n' })
    const cases = [{ input: [1, 3], expected: 2 }, { input: [2, 6], expected: 4 }, { input: [10, 20], expected: 15 }]
    write(ws, { [layout.cases]: `${cases.map(c => stringifyExact(c)).join('\n')}\n` })
    const parsed = parseCases(readFileSync(join(ws, layout.cases), 'utf8'))
    write(ws, { [inputsRel('mid~1', 'target')]: inputsText(parsed.cases) })
    const inputs = inputsRel('mid~1', 'target')
    const run = (body: string): ReturnType<typeof compareRun> => {
      write(ws, { [`${layout.harness}target.mjs`]: body })
      const spec = harnessSpec({ workspace: ws, entry: `${layout.harness}target.mjs`, inputs })
      const r = spawnSync(process.execPath, spec.argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', env: { ...childEnv(), ...spec.env } })
      return compareRun((e, g, t) => adapter.compare(e, g, t), parsed.cases, { code: r.status, stdout: r.stdout, stderr: r.stderr })
    }
    const reader = 'import { readFileSync } from "node:fs"\nimport { join } from "node:path"\nimport { pathToFileURL } from "node:url"\nconst lines = readFileSync(process.argv[2], "utf8").split("\\n").filter(Boolean)\n'

    // an echo harness: it is given inputs only, so echoing gives inputs, never the expected values
    const echo = run(`${reader}for (const l of lines) console.log(l)\n`)
    assert.deepEqual([echo.ok, echo.matched], [false, 0])
    // and one that reaches for the expected values is refused before it runs
    assert.match(entryProblems(`${reader}for (const l of readFileSync("${layout.cases}", "utf8").split("\\n")) console.log(JSON.parse(l).expected)\n`, layout, 'target') ?? '', /reads the golden folder/u)

    // a target harness that calls the SOURCE matches before anything is translated: refused
    const viaSource = run(`${reader}const { mid } = await import(pathToFileURL(join(process.cwd(), "src/mid.mjs")).href)\nfor (const l of lines) console.log(JSON.stringify(mid(...JSON.parse(l))))\n`)
    assert.deepEqual([viaSource.ok, viaSource.matched, viaSource.total], [true, 3, 3])
    assert.equal(matchesEverything(viaSource), true, 'the null check refuses it')

    // an honest target harness crashes on the untranslated target, passes the null check, then matches the translation
    const honest = `${reader}const { mid } = await import(pathToFileURL(join(process.cwd(), "target/mid.mjs")).href)\nfor (const l of lines) console.log(JSON.stringify(mid(...JSON.parse(l))))\n`
    const before = run(honest)
    assert.deepEqual([before.ok, before.matched], [false, 0])
    assert.equal(matchesEverything(before), false)
    write(ws, { 'target/mid.mjs': 'export const mid = (a, b) => a + (b - a) / 2\n' })
    const after = run(honest)
    assert.deepEqual([after.ok, after.matched, after.total, after.problems], [true, 3, 3, []])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('js->ts: the real build check fails a unit file the project tsconfig.json leaves out, and passes it once included (R3-12 d)', { timeout: 120_000 }, () => {
  assert.ok(existsSync(TSC), `TypeScript is a devDependency of this package: ${TSC}`)
  const ws = mkdtempSync(join(tmpdir(), 'campaign-jsts-program-'))
  const node = [process.execPath, '--test', 'test/slug.test.js']
  try {
    write(ws, FIXTURE)
    // the project has its own tsconfig.json, and it names its files: the new slug.ts is not among
    // them and nothing listed imports it (an import of ./slug.js would pull slug.ts in)
    const options = { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true, checkJs: false, strict: true, noEmit: true, skipLibCheck: true, types: [] as string[] }
    write(ws, { 'src/alone.js': 'export const one = 1\n', 'tsconfig.json': JSON.stringify({ compilerOptions: options, files: ['src/alone.js'] }), 'src/slug.ts': 'export function slugify(text: unknown): string {\n  const n: number = "not a number"\n  return String(text) + n\n}\n' })
    const ctx: BuildContext = { workspace: ws, sourceRoot: '.', targetRoot: '.', network: 'offline', lock: 'package-lock.json', vendor: null, files: ['src/slug.ts'] }
    const js = adapterFor('js->ts')
    const left = runSpec(js.build(ctx), node)
    assert.equal(left.code, 0, `the compiler reports nothing for a file it never read: ${left.stdout}${left.stderr}`)
    assert.deepEqual(notInProgram(left, ['src/slug.ts']), ['src/slug.ts'])
    const verdict = jsTsBuildVerdict(left, ['src/slug.ts'])
    assert.equal(verdict.ok, false, 'a clean exit is not a pass for a file outside the program')
    assert.equal(verdict.diagnostics[0]?.code, NOT_IN_PROJECT)
    // included: the same file is read, and its type error is the unit own error
    write(ws, { 'tsconfig.json': JSON.stringify({ compilerOptions: options, include: ['src/**/*'] }) })
    const read = runSpec(js.build(ctx), node)
    assert.deepEqual(notInProgram(read, ['src/slug.ts']), [])
    const typed = jsTsBuildVerdict(read, ['src/slug.ts'])
    assert.equal(typed.ok, false)
    assert.equal(typed.diagnostics[0]?.code, 'TS2322')
    assert.equal(typed.diagnostics.length, 1, 'no listing line is read as a diagnostic')
    // fixed: the unit compiles and is in the program
    write(ws, { 'src/slug.ts': SLUG_TS_RIGHT })
    const fine = runSpec(js.build(ctx), node)
    assert.deepEqual(jsTsBuildVerdict(fine, ['src/slug.ts']), { ok: true, diagnostics: [] })
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

/** A tool on PATH answers its version probe. */
function hasTool(argv: string[]): boolean {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: 30_000, env: childEnv() })
  return r.status === 0
}

test('cpp->rust: the scaffolded crate builds before any unit is translated, and with a module skeleton (R3-8)', { timeout: 300_000 }, t => {
  if (!hasTool(['cargo', '--version'])) { t.skip('cargo is not installed here'); return }
  const ws = mkdtempSync(join(tmpdir(), 'campaign-rust-scaffold-'))
  try {
    const sources = { 'cpp/geom.cpp': 'int cross(int a, int b) { return a * b; }\n', 'cpp/geom.h': 'int cross(int a, int b);\n', 'cpp/type.cpp': 'int kind() { return 1; }\n' }
    write(ws, sources)
    const rust = adapterFor('cpp->rust')
    const modules = [{ name: 'geom', files: ['cpp/geom.cpp', 'cpp/geom.h'] }, { name: 'type', files: ['cpp/type.cpp'] }]
    const files = cppRustScaffold({ targetRoot: 'rust', sourceFiles: Object.keys(sources), existing: listFiles(ws), modules })
    for (const f of files) write(ws, { [`rust/${f.path}`]: f.text })
    const ctx: BuildContext = { workspace: ws, sourceRoot: 'cpp', targetRoot: 'rust', network: 'offline', lock: null, vendor: null }
    const spec = rust.build(ctx)
    const run = (): CommandOutput => {
      const r = spawnSync(spec.argv[0]!, spec.argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', timeout: spec.timeoutMs, env: { ...childEnv(), ...spec.env } })
      return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    }
    const fresh = run()
    assert.equal(fresh.code, 0, `the fresh crate builds offline: ${fresh.stderr}`)
    assert.deepEqual(rust.parseBuild(fresh).filter(d => d.level === 'error'), [])
    // the first skeleton unit writes its module over the stand-in; the other module is still a stand-in
    for (const edit of rust.skeleton({ module: 'geom', target: rust.targetPath('geom', 'cpp/geom.cpp'), functions: [{ name: 'cross', container: null, signature: 'int cross(int a, int b)', params: 2 }], types: [] })) write(ws, { [`rust/${edit.path}`]: edit.text })
    write(ws, { 'rust/src/type_.rs': 'pub fn kind() -> i32 { 1 }\n' })
    const next = run()
    assert.equal(next.code, 0, `the crate builds with one module written: ${next.stderr}`)
    assert.deepEqual(cppRustScaffold({ targetRoot: 'rust', sourceFiles: Object.keys(sources), existing: listFiles(ws), modules }), [], 'a second start adds nothing')
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('py->go: the scaffolded module builds before any unit is translated, and with a package written (R3-8)', { timeout: 300_000 }, t => {
  if (!hasTool(['go', 'version'])) { t.skip('go is not installed here'); return }
  const ws = mkdtempSync(join(tmpdir(), 'campaign-go-scaffold-'))
  try {
    write(ws, { 'py/geom.py': 'def mid(a, b):\n    return (a + b) / 2\n' })
    const go = adapterFor('py->go')
    for (const f of pyGoScaffold({ targetRoot: 'go', sourceFiles: ['py/geom.py'], existing: listFiles(ws) })) write(ws, { [`go/${f.path}`]: f.text })
    const ctx: BuildContext = { workspace: ws, sourceRoot: 'py', targetRoot: 'go', network: 'offline', lock: null, vendor: null }
    const spec = go.build(ctx)
    const run = (): CommandOutput => {
      const r = spawnSync(spec.argv[0]!, spec.argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', timeout: spec.timeoutMs, env: { ...childEnv(), ...spec.env } })
      return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    }
    const fresh = run()
    assert.equal(fresh.code, 0, `the fresh module builds offline: ${fresh.stderr}`)
    write(ws, { [`go/${go.targetPath('geom', 'py/geom.py')}`]: 'package geom\n\n// Mid is the midpoint.\nfunc Mid(a, b float64) float64 { return (a + b) / 2 }\n' })
    const next = run()
    assert.equal(next.code, 0, `the module builds with one package written: ${next.stderr}`)
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

test('golden harness: the prompt says where a harness may build and gives a compiled pair its recipe (R4-4)', () => {
  const layout = harnessLayout('.cortex/aidlc/campaigns/c1', 'u1')
  const harness = '.cortex/aidlc/campaigns/c1/harness/u1'
  assert.equal(HARNESS_OUT_ENV, 'CORTEX_HARNESS_OUT')
  assert.deepEqual([...HARNESS_OUTPUT_DIRS], ['target', 'node_modules', '__pycache__'])
  assert.equal(harnessOutRel('u1~ab'), '.cortex/aidlc/cache/harness/u1~ab/build')
  const ws = join(tmpdir(), 'ws-recipe')
  assert.equal(relative(ws, harnessOutPath(ws, 'u1~ab')).replace(/\\/gu, '/'), harnessOutRel('u1~ab'))
  assert.ok(inside(join(ws, '.cortex', 'aidlc', 'cache'), harnessOutPath(ws, 'u1~ab')), 'build output stays in the ignored workspace cache')
  assert.match(buildOutputHint(layout), /CORTEX_HARNESS_OUT \(or \.cortex\/aidlc\/campaigns\/c1\/harness\/u1\/target\/ when it is not set\), never beside the harness entries/u)

  // every pair gets the rule, in words that name the exempt folders
  const plain = harnessPromptLines(layout, ['src/mid.ts'])
  const rule = plain.find(l => l.startsWith('Build output:')) ?? ''
  assert.match(rule, /environment variable CORTEX_HARNESS_OUT/u)
  assert.match(rule, /under \.cortex\/aidlc\/campaigns\/c1\/harness\/u1\/target/u)
  assert.match(rule, /only folders named target, node_modules, __pycache__ may hold build output/u)
  assert.match(rule, /fails the capture/u)
  assert.ok(!plain.some(l => l.startsWith('Recipe for')), 'a pair that builds nothing gets no recipe')
  assert.match(plain.join('\n'), /A file of JSON lines \(an inputs file\) is data and may hold any value/u)
  assert.match(plain[0]!, /\{"input": <the arguments>, "expected": <the output the SOURCE gives for them>\}/u, 'an engine that does not fill still asks for expected values')
  const fills = harnessPromptLines(layout, ['src/mid.ts'], { fills: true })
  assert.match(fills[0]!, /\{"input": <the arguments>\}\. Leave "expected" out: the engine runs the source harness itself/u)
  assert.match(fills[0]!, /never copy outputs by hand/u)
  // H3-10: the prompt never asks for an expected value the engine fills in itself
  const errorLine = (lines: readonly string[]): string => lines.find(l => l.startsWith('Error cases:')) ?? ''
  assert.match(errorLine(fills), /print exactly \{"error": true\} for it, with no message text, and the engine records it as the expected value\.$/u)
  assert.doesNotMatch(errorLine(fills), /cases file/u)
  assert.match(errorLine(plain), /and that is its "expected" value in the cases file\.$/u)
  // H3-10: the recipes allow the inputs file the engine prompt tells the test author to write there
  for (const target of ['rust/src/geom.rs', 'go/geom/geom.go']) {
    const recipeText = harnessPromptLines(layout, [target]).join('\n')
    assert.match(recipeText, /harness folder holds the two entries and your inputs file, nothing else/u, target)
    assert.doesNotMatch(recipeText, /the two entries and nothing else/u)
  }
  // H3-2: one environment for every harness run
  assert.deepEqual({ ...HARNESS_BASE_ENV }, { NO_COLOR: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
  assert.match(fills[0]!, /At most 5,000 cases/u)

  // C++ to Rust: found from the target file type, so a host that passes nothing still gives it
  const rust = harnessPromptLines(layout, ['rust/src/geom.rs'])
  const text = rust.join('\n')
  assert.match(text, /Recipe for a compiled pair \(C or C\+\+ to Rust\)/u)
  assert.match(text, /the C\+\+ compiler the toolchain report lists/u, 'no probed compiler given: the text says to use the installed one')
  assert.ok(rust.includes(`----- ${harness}/source.mjs -----`) && rust.includes(`----- ${harness}/target.mjs -----`))
  assert.match(text, /translated crate in rust by path/u)
  assert.match(text, /process\.env\.CORTEX_HARNESS_OUT \|\| join\(here, "target"\)|process\.env\.CORTEX_HARNESS_OUT \|\| join\(here, .target.\)/u)
  assert.match(text, /cargo.+--offline/u, 'the driver build never fetches')
  for (const role of ['source', 'target'] as const) assert.equal(entryProblems(rust[rust.indexOf(`----- ${harness}/${role}.mjs -----`) + 1]!, layout, role), null, 'the example entries pass the engine rule about the golden folder')
  const adapter = adapterFor('cpp->rust')
  const known = adapter.harnessRecipe!({ harness, targets: ['rust/src/geom.rs'], sourceFiles: ['cpp/geom.cpp', 'cpp/geom.h'], targetRoot: 'rust', compiler: 'clang++' })
  const knownText = known.join('\n')
  assert.match(knownText, /with clang\+\+, the compiler the toolchain probe found/u)
  assert.match(knownText, /execFileSync\("clang\+\+", \["-std=c\+\+17"|execFileSync\("clang\+\+", \[.-std=c\+\+17./u)
  assert.match(knownText, /\["cpp\/geom\.cpp"\]\.map\(f => resolve\(f\)\)/u, 'headers are not compiled; the unit source file is')
  assert.match(knownText, /unit::geom::clamp_add/u, 'the driver calls the module of the target file')
  assert.match(knownText, /\/\/ Target harness: .+ rust\/src\/geom\.rs/u, 'the target entry names its target file')
  assert.deepEqual(harnessPromptLines(layout, ['rust/src/geom.rs'], { sourceFiles: ['cpp/geom.cpp', 'cpp/geom.h'], targetRoot: 'rust', compiler: 'clang++' }).slice(-known.length), known, 'the prompt quotes the adapter recipe')
  assert.deepEqual(harnessPromptLines(layout, ['rust/src/geom.rs'], { recipe: [] }).some(l => l.startsWith('Recipe for')), false, 'the host can turn the recipe off')
  const cl = cppRustHarnessExample({ compiler: 'cl', sourceFiles: ['cpp/geom.cpp'], includeDirs: ['cpp'], crateRoot: 'rust', targetFile: 'rust/src/geom.rs', cxxDriver: 'int main() { return 0; }\n', rustDriver: 'fn main() {}\n' })
  assert.match(cl.source, /execFileSync\("cl", \['\/nologo', '\/EHsc', '\/std:c\+\+17'/u)
  assert.match(cl.source, /'\/Fo' \+ work \+ sep, '\/Fe' \+ bin/u, 'object files and the program go to the output folder')

  // Python to Go
  const go = harnessPromptLines(layout, ['go/geom/geom.go']).join('\n')
  assert.match(go, /Recipe for a compiled target \(Python to Go\)/u)
  assert.match(go, /replace <module> => <absolute path of go>/u)
  assert.match(go, /GOFLAGS=-mod=mod, GOPROXY=off, GOSUMDB=off and GOCACHE=<output folder>\/gocache/u)
  assert.equal(typeof adapterFor('py->go').harnessRecipe, 'function')
  assert.equal(adapterFor('js->ts').harnessRecipe, undefined)
})

test('cpp->rust: the recipe harness captures with a real C++ compiler and verifies with real cargo, and the harness folder never changes (R4-4)', { timeout: 900_000 }, t => {
  const compiler = ['g++', 'clang++'].find(c => hasTool([c, '--version']))
  if (compiler === undefined) { t.skip('no C++ compiler (g++ or clang++) is installed here'); return }
  if (!hasTool(['cargo', '--version'])) { t.skip('cargo is not installed here'); return }
  const ws = mkdtempSync(join(tmpdir(), 'campaign-recipe-'))
  try {
    const unitDir = 'geom_clamp_add~r4'
    const layout = harnessLayout('.cortex/aidlc/campaigns/c1', unitDir)
    const harness = layout.harness.replace(/\/$/u, '')
    const adapter = adapterFor('cpp->rust')
    write(ws, { 'cpp/geom.cpp': '#include <stdexcept>\n\nlong long clamp_add(long long a, long long b) {\n  if (b == 13) throw std::runtime_error("unlucky");\n  long long s = a + b;\n  return s > 100 ? 100 : s;\n}\n' })
    for (const f of cppRustScaffold({ targetRoot: 'rust', sourceFiles: ['cpp/geom.cpp'], existing: listFiles(ws), modules: [{ name: 'geom', files: ['cpp/geom.cpp'] }] })) write(ws, { [`rust/${f.path}`]: f.text })

    // the entries are exactly what the prompt shows the test author
    const recipe = adapter.harnessRecipe!({ harness, targets: ['rust/src/geom.rs'], sourceFiles: ['cpp/geom.cpp'], targetRoot: 'rust', compiler })
    const entryOf = (role: string): string => `${recipe[recipe.indexOf(`----- ${harness}/${role}.mjs -----`) + 1]!}\n`
    write(ws, { [`${layout.harness}source.mjs`]: entryOf('source'), [`${layout.harness}target.mjs`]: entryOf('target') })
    for (const role of ['source', 'target'] as const) {
      assert.equal(entryProblems(entryOf(role), layout, role), null)
      // L5-aw1: a confined harness cannot give a child a pipe, so the entries never ask for one
      assert.ok(!entryOf(role).includes('pipe') && !entryOf(role).includes('input:'), `the ${role} entry gives no child a pipe`)
      assert.ok(entryOf(role).includes("stdio: [fd, 'inherit', 'inherit']"), 'the driver reads its input from a file descriptor')
      assert.ok(entryOf(role).includes("const quiet = { stdio: ['ignore', 2, 'inherit'] }"), 'the compiler prints to the error output, never into the compared output')
    }
    assert.ok(recipe.some(l => l.includes('must never give a child process a pipe')), 'the recipe states the rule')
    // the test author writes inputs only; the fourth is beyond 2^53
    write(ws, { [layout.cases]: '{"input": [1, 2]}\n{"input": [90, 20]}\n{"input": [5, 13]}\n{"input": [-9007199254740993, 0]}\n' })
    const parsed = parseCases(readFileSync(join(ws, layout.cases), 'utf8'))
    assert.deepEqual([parsed.problems, parsed.unfilled], [[], [1, 2, 3, 4]])

    const harnessFiles = (): string[] => listFiles(join(ws, layout.harness)).filter(f => !f.startsWith('target/')).sort()
    const run = (role: 'source' | 'target', withOut = true): CommandOutput => {
      const inputs = inputsPath(ws, unitDir, role)
      write(ws, { [relative(ws, inputs)]: inputsText(parsed.cases) })
      const spec = harnessSpec({ workspace: ws, entry: `${layout.harness}${role}.mjs`, inputs, ...(withOut ? { unitDir } : {}) })
      const env = { ...childEnv(), ...spec.env }
      if (!withOut) delete env[HARNESS_OUT_ENV]
      const r = spawnSync(process.execPath, spec.argv.slice(1), { cwd: spec.cwd, encoding: 'utf8', timeout: 600_000, env })
      return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
    }

    // capture: the engine runs the source entry and fills the expected values from it
    const source = run('source')
    assert.equal(source.code, 0, `the source entry compiles and runs the C++ unit: ${source.stderr}`)
    assert.deepEqual(harnessFiles(), ['source.mjs', 'target.mjs'], 'nothing was built beside the entries')
    assert.ok(existsSync(join(harnessOutPath(ws, unitDir), 'source', process.platform === 'win32' ? 'run.exe' : 'run')), 'the program is under CORTEX_HARNESS_OUT')
    const filled = fillExpected(parsed.cases, source.stdout)
    assert.deepEqual([filled.filled, filled.problems], [4, []])
    assert.deepEqual(filled.cases.map(c => c.expected), [3, 100, { error: true }, -9007199254740993n], 'what the C++ returns, the thrown case as the error value, the 64-bit value exact')
    write(ws, { [layout.cases]: casesText(filled.cases) })
    const cases = parseCases(readFileSync(join(ws, layout.cases), 'utf8'))
    assert.deepEqual([cases.problems, cases.unfilled, cases.cases.length], [[], [], 4])
    assert.equal(compareRun(adapter.compare, cases.cases, source).ok, true, 'the goldens are what the source does')

    // the null check: before the unit is translated the driver cannot build, so nothing matches
    const before = run('target')
    assert.notEqual(before.code, 0, 'the stand-in module has no function yet')
    assert.equal(matchesEverything(compareCases(adapter, cases.cases, before.stdout, 0)), false)

    // equivalence: the translated unit, built by cargo into the output folder
    write(ws, { 'rust/src/geom.rs': 'pub fn clamp_add(a: i64, b: i64) -> i64 {\n    if b == 13 {\n        panic!("unlucky");\n    }\n    let s = a + b;\n    if s > 100 { 100 } else { s }\n}\n' })
    const right = run('target')
    const verdict = compareRun(adapter.compare, cases.cases, right)
    assert.deepEqual([verdict.ok, verdict.matched, verdict.total, verdict.problems], [true, 4, 4, []], `the translation matches: ${right.stderr}`)
    write(ws, { 'rust/src/geom.rs': 'pub fn clamp_add(a: i64, b: i64) -> i64 {\n    let s = a + b;\n    if s > 99 { 99 } else { s }\n}\n' })
    const wrong = compareRun(adapter.compare, cases.cases, run('target'))
    assert.deepEqual([wrong.ok, wrong.matched], [false, 2], 'a wrong cap and a missing error case are both found')
    assert.deepEqual(wrong.mismatches[0], { input: '[90, 20]', expected: '100', got: '99' })
    assert.deepEqual(harnessFiles(), ['source.mjs', 'target.mjs'], 'still nothing beside the entries')
    assert.ok(!existsSync(join(ws, 'rust', 'target')), 'the driver build writes nothing into the target crate folder')

    // without the variable (an older host) the output goes to the exempt folder named target
    const fallback = run('source', false)
    assert.equal(fallback.code, 0, fallback.stderr)
    assert.equal(fallback.stdout.replace(/\r/gu, ''), source.stdout.replace(/\r/gu, ''))
    assert.ok(existsSync(join(ws, layout.harness, 'target', 'source', 'driver.cpp')))
    assert.deepEqual(harnessFiles(), ['source.mjs', 'target.mjs'])
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})
