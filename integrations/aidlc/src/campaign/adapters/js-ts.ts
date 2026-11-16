/**
 * JavaScript to TypeScript (B.6). Build check: the project's own `tsc --noEmit --pretty false`
 * (through `npm exec --offline --no`, never downloaded); no bridge is needed: an untranslated file
 * stays JavaScript under `allowJs`. The check covers the whole project, so a unit is judged only on
 * errors in its own files and on file-less errors (`jsTsBuildVerdict`). The check also prints the
 * files of the program (`--listFiles`), and a unit whose file is not among them fails (R3-12 d): a
 * project `tsconfig.json` whose `include` or `files` leaves the new `.ts` out would otherwise
 * report no error for a file the compiler never read.
 *
 * Equivalence (S1-1): the project's existing test suite, unchanged, run against JavaScript emitted
 * FROM the translated TypeScript. The translation is in place (`src/slug.js` becomes `src/slug.ts`
 * beside it) and the original `.js` stays, so the suite run where it is would load the original.
 * `testPlan` builds a shadow tree under the workspace cache: every project file copied verbatim
 * except the originals a `.ts` replaces, the translated files emitted there by the project's own
 * compiler (`jsx: preserve`, so `.ts`/`.mts`/`.cts`/`.tsx` give the `.js`/`.mjs`/`.cjs`/`.jsx`
 * the tests import), then the unchanged test command runs in the shadow tree. A missing emitted
 * file fails the check; the original is never put in its place. Only READY files are emitted
 * (`emit`, from `readyTargets`: the unit under check and files whose every unit is verified); the
 * original of any other `.ts` runs as written.
 *
 * Plan (`planOptions`): one unit per file and no skeleton units, because a partly translated file
 * cannot pass the suite and an untranslated file needs no stub. Tool configuration files
 * (`TOOL_CONFIG`) are not planned: they stay JavaScript, and the design says how many.
 *
 * Scaffold (S2-7): a project with no `tsconfig.json` gets a minimal one after approval (JavaScript
 * allowed beside TypeScript, strict, no output, `include` of the source folders); the design lists it.
 *
 * Install rule (B.4, offline first): when installed packages are already present (`node_modules`
 * found, `ctx.vendor !== null`) there is no install at all (`install` returns null), because
 * `npm ci` deletes the existing `node_modules` before it resolves anything and the npm cache is the
 * fresh workspace-local one, so an offline run would wipe a working tree and then fail with
 * ENOTCACHED. With a lock file and no `node_modules`: `npm ci --ignore-scripts`. With neither: no
 * install offline, `npm install --ignore-scripts` in fetch mode.
 */

import { join } from 'node:path'
import { REGISTRIES, networkFlags } from '../network.js'
import { cacheDir } from '../store.js'
import { codeOf } from '../util.js'
import { NOT_IN_PROJECT, cacheEnvFor, compareGolden, parseTestCounts, parseTsc, posixPath, rootPrefix, toolchainReport } from './shared.js'
import type { BuildContext, CommandOutput, CommandSpec, Diagnostic, MappingRule, PairAdapter, ScaffoldFile, ScaffoldInput, TestPlan, ToolSpec } from './types.js'

const NODE = 'Install Node.js 20 or newer (https://nodejs.org), then start the campaign again.'
const TOOLS: ToolSpec[] = [
  { name: 'node', probe: ['node', '--version'], purpose: 'runs the tests', role: 'target', hint: NODE },
  { name: 'npm', probe: ['npm', '--version'], purpose: 'installs dependencies and runs the test script', role: 'target', hint: NODE },
  { name: 'tsc', probe: ['npm', 'exec', '--offline', '--no', '--', 'tsc', '--version'], cwd: 'target', purpose: 'type-checks the TypeScript target', role: 'target', hint: 'Add TypeScript to the project (`npm install --save-dev typescript`) or install it globally.' },
]
/** The `modules` rule: a `require(` that is not the right side of `import x = require(...)`, or any `module.exports`. */
const MODULES_PATTERN = '(?<!\\bimport\\s+[\\w$]+\\s*=\\s*)\\brequire\\(|module\\.exports'
const MAPPING: MappingRule[] = [
  { id: 'any', source: 'untyped values', target: 'explicit types; `any` only within the unsafe budget', check: { kind: 'grep', pattern: ':\\s*any\\b|\\bas any\\b', description: 'no `any` beyond the budget' } },
  // a CommonJS file that ends `module.exports = value` must become `export = value`: `export default`
  // makes require() return { default: value }, and the unchanged tests fail. `import x = require(...)`
  // is the TypeScript form of a CommonJS import, so the pattern lets it through (the lookbehind).
  {
    id: 'modules', source: 'require() and module.exports',
    target: 'import and export; a file that assigns one value to module.exports uses `export = value` (never `export default`)',
    check: { kind: 'grep', pattern: MODULES_PATTERN, description: 'no require() call and no module.exports; `import x = require(...)` and `export = value` are allowed' },
  },
  { id: 'equality', source: 'loose equality', target: 'kept as written (behaviour policy exact)', check: { kind: 'review', pattern: null, description: '`==` is changed only under the intent policy' } },
  { id: 'jsdoc', source: 'JSDoc types', target: 'TypeScript types', check: { kind: 'review', pattern: null, description: 'JSDoc type tags become annotations' } },
  { id: 'ignore', source: 'type errors', target: 'fixed, not silenced', check: { kind: 'grep', pattern: '@ts-ignore|@ts-nocheck', description: 'no @ts-ignore; @ts-expect-error needs a reason', inComments: true } },
  // the equivalence emit compiles each file on its own (noResolve), so a type-only name imported or
  // re-exported as a value survives into the JavaScript and fails at run time
  { id: 'type-imports', source: 'imports and re-exports of types', target: '`import type` and `export type { T }` for names that are only types (each file is emitted on its own)', check: { kind: 'review', pattern: null, description: 'a name that is only a type is never imported or re-exported as a value' } },
]

function npm(ctx: BuildContext, args: string[], purpose: CommandSpec['purpose']): CommandSpec {
  const net = networkFlags('npm', ctx.network, { lock: ctx.lock, vendor: ctx.vendor })
  return { argv: ['npm', ...args, ...net.args], env: { ...cacheEnvFor(ctx.workspace, ['npm']), ...net.env, NO_COLOR: '1' }, cwd: join(ctx.workspace, ctx.targetRoot), timeoutMs: 10 * 60_000, network: ctx.network, purpose }
}

/**
 * The npm install step under the rule in the header: null when `node_modules` is present (never
 * `npm ci` over installed packages), `npm ci` with a lock file, `npm install` only in fetch mode.
 * Shared with the in-place refactor adapter's npm kind.
 */
export function npmInstall(ctx: BuildContext, run: (args: string[]) => CommandSpec): CommandSpec | null {
  if (ctx.vendor !== null) return null
  if (ctx.lock !== null) return run(['ci', '--ignore-scripts'])
  return ctx.network === 'fetch' ? run(['install', '--ignore-scripts']) : null
}

/**
 * The project's own TypeScript compiler (`node_modules/.bin`, usually a devDependency, not on
 * PATH), run through `npm exec` from the target root: `--offline` and `--no` so a missing compiler
 * fails instead of being downloaded.
 */
export const TSC_EXEC = ['npm', 'exec', '--offline', '--no', '--', 'tsc'] as const

function tsc(ctx: BuildContext, args: string[], purpose: CommandSpec['purpose']): CommandSpec {
  return {
    argv: [...TSC_EXEC, '--noEmit', '--pretty', 'false', ...args, '-p', 'tsconfig.json'],
    env: { ...cacheEnvFor(ctx.workspace, ['npm']), npm_config_offline: 'true', NO_COLOR: '1' },
    cwd: join(ctx.workspace, ctx.targetRoot), timeoutMs: 5 * 60_000, network: 'none', purpose,
  }
}

const posix = posixPath
/** Folders a shadow tree never copies: installed packages, version control, Cortex's own state and caches. */
const SKIP_DIR = /(?:^|\/)(?:node_modules|\.git|\.cortex)(?:\/|$)/u
const TARGET_FILE = /\.(?:ts|mts|cts|tsx)$/u
const DECLARATION = /\.d\.(?:ts|mts|cts)$/u

/** The target file name of a JavaScript source file (`.js` to `.ts`, `.mjs` to `.mts`, `.cjs` to `.cts`, `.jsx` to `.tsx`). */
export function tsName(sourceFile: string): string {
  return sourceFile.replace(/\.jsx$/u, '.tsx').replace(/\.mjs$/u, '.mts').replace(/\.cjs$/u, '.cts').replace(/\.js$/u, '.ts')
}

/** The file `tsc` emits for a translated file under `jsx: preserve`: the name the original had. */
export function emittedName(targetFile: string): string {
  return targetFile.replace(/\.tsx$/u, '.jsx').replace(/\.mts$/u, '.mjs').replace(/\.cts$/u, '.cjs').replace(/\.ts$/u, '.js')
}

/**
 * Tool configuration files, matched on the file name: they stay JavaScript under the bridge,
 * because their tools load them by these names (ESLint reads no `.eslintrc.ts`, Jest needs an
 * extra loader for `jest.config.ts` or reports two configurations). `*.config.js` and `*.conf.js`
 * (`.cjs`/`.mjs` too), with a prefix of any dots (`webpack.prod.config.js`) and one variant
 * after the word (`webpack.config.prod.js`, which `webpack --config` names; `karma.conf.js`,
 * `wdio.conf.js`, `protractor.conf.js` and `nightwatch.conf.js`, which those runners look up by
 * default), `.*rc.js`/`.cjs`/`.mjs`, `Gruntfile.js` and `gulpfile.js`/`.mjs`/`.cjs`.
 */
export const TOOL_CONFIG: readonly RegExp[] = [/^.+\.conf(?:ig)?(?:\.[\w-]+)?\.[cm]?js$/u, /^\..*rc\.[cm]?js$/u, /^Gruntfile\.js$/u, /^gulpfile\.[cm]?js$/u]

/** The compiler options of the scaffolded `tsconfig.json` (also the emit base when a project has none). */
const SCAFFOLD_OPTIONS = {
  target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', allowJs: true, checkJs: false, strict: true, noEmit: true,
  skipLibCheck: true, esModuleInterop: true, resolveJsonModule: true, forceConsistentCasingInFileNames: true,
} as const

/**
 * The minimal `tsconfig.json` a project without one needs (S2-7): JavaScript allowed beside the
 * translated TypeScript (`allowJs`, unchecked), strict as the design's lint setting, no output
 * (the build is a check), `include` of the folders that hold the planned source files (a source
 * file at the target root is listed by name, with its TypeScript name). Nothing when the target
 * root already has a `tsconfig.json`.
 */
export function jsTsScaffold(input: ScaffoldInput): ScaffoldFile[] {
  const prefix = rootPrefix(input.targetRoot)
  if (input.existing.some(f => posix(f) === `${prefix}tsconfig.json`)) return []
  const folders = new Set<string>()
  const rootFiles = new Set<string>()
  for (const file of input.sourceFiles) {
    const path = posix(file)
    if (!path.startsWith(prefix)) continue
    const rel = path.slice(prefix.length)
    if (rel.length === 0 || SKIP_DIR.test(rel)) continue
    const slash = rel.indexOf('/')
    if (slash < 0) { rootFiles.add(rel); rootFiles.add(tsName(rel)) } else folders.add(rel.slice(0, slash))
  }
  const include = [...[...folders].sort().map(f => `${f}/**/*`), ...[...rootFiles].sort()]
  const config = { compilerOptions: SCAFFOLD_OPTIONS, include: include.length > 0 ? include : ['**/*'], exclude: ['node_modules', '.cortex'] }
  return [{
    path: 'tsconfig.json',
    text: `${JSON.stringify(config, null, 2)}\n`,
    why: 'The TypeScript compiler reads its settings from tsconfig.json and the project has none, so a minimal one is added before the first build: JavaScript allowed beside TypeScript, strict checks, no output files.',
  }]
}

/**
 * The equivalence run of `js->ts` (S1-1; the steps are `TestPlan`'s). `files` is every workspace
 * file, workspace-relative. The shadow tree is `<workspace>/.cortex/aidlc/cache/js-ts/tree`;
 * package imports resolve by walking up from it to the workspace's `node_modules` (the `js->ts`
 * target root is the workspace root), and `NODE_PATH` names the target root's `node_modules` for
 * CommonJS projects whose target root is elsewhere.
 *
 * `emit` (workspace-relative target files, from `readyTargets`): only those translated files are
 * emitted. Any other `.ts` beside its original (a skeleton stub, the file of a unit still
 * translating, failed or parked) is neither emitted nor copied, and its original `.js` is copied
 * verbatim, so one unfinished unit never fails the check of another. A TypeScript file with no
 * original beside it is the project's own and is always emitted. A file in `emit` that does not
 * exist fails the check (`Not emitted`) instead of running its original. Absent `emit`: every
 * translated file is emitted. The emit runs with `noResolve` (each listed file compiled on its
 * own, as `transpileModule` does), so a `.ts` that a listed file imports is never pulled into the
 * emit and written over the verbatim original.
 */
export function jsTsTestPlan(ctx: BuildContext, files: readonly string[], emit?: readonly string[]): TestPlan {
  const prefix = rootPrefix(ctx.targetRoot)
  const rootAbs = join(ctx.workspace, ctx.targetRoot)
  const clean = cacheDir(ctx.workspace, 'js-ts')
  const tree = join(clean, 'tree')
  const rel: string[] = []
  for (const file of files) {
    const path = posix(file)
    if (!path.startsWith(prefix)) continue
    const r = path.slice(prefix.length)
    if (r.length > 0 && !SKIP_DIR.test(r)) rel.push(r)
  }
  const relSet = new Set(rel)
  const isTarget = (f: string): boolean => TARGET_FILE.test(f) && !DECLARATION.test(f)
  const targets = rel.filter(isTarget)
  let allowed: Set<string> | null = null
  if (emit !== undefined) {
    allowed = new Set<string>()
    for (const file of emit) {
      const path = posix(file)
      if (path.startsWith(prefix) && isTarget(path.slice(prefix.length))) allowed.add(path.slice(prefix.length))
    }
  }
  // emitted: every translated file without `emit`; with it, the ready ones plus the project's own TypeScript
  const translated = targets.filter(f => allowed === null || allowed.has(f) || !relSet.has(emittedName(f))).sort()
  // a ready file that does not exist is expected anyway, so the check fails instead of running its original
  const absent = allowed === null ? [] : [...allowed].filter(f => !relSet.has(f)).sort()
  const targetSet = new Set(targets)
  // never copied: any `.ts` (emitted, or held back with its original running instead) and the
  // originals of the emitted and absent files (a failed emit cannot fall back to them)
  const replaced = new Set([...translated, ...absent].map(emittedName))
  const copy = rel.filter(f => !targetSet.has(f) && !replaced.has(f)).sort().map(f => ({ from: join(rootAbs, f), to: join(tree, f) }))
  const hasConfig = rel.includes('tsconfig.json')
  const configPath = join(clean, 'tsconfig.emit.json')
  const config = {
    ...hasConfig ? { extends: posix(join(rootAbs, 'tsconfig.json')) } : {},
    compilerOptions: {
      ...hasConfig ? {} : SCAFFOLD_OPTIONS,
      // emit the listed files only, each on its own: untranslated JavaScript is copied verbatim, never
      // rewritten, and a held-back .ts that a listed file imports is never pulled in (noResolve)
      noEmit: false, allowJs: false, checkJs: false, noEmitOnError: false, noResolve: true,
      outDir: posix(tree), rootDir: posix(rootAbs), jsx: 'preserve',
      declaration: false, declarationMap: false, emitDeclarationOnly: false, sourceMap: false, inlineSourceMap: false, inlineSources: false,
      composite: false, incremental: false, skipLibCheck: true,
    },
    files: translated.map(f => posix(join(rootAbs, f))),
    include: [] as string[],
  }
  const env = { ...cacheEnvFor(ctx.workspace, ['npm']), npm_config_offline: 'true', NO_COLOR: '1' }
  const testSpec = npm({ ...ctx, network: 'offline' }, ['test', '--silent'], 'test')
  return {
    clean,
    copy,
    write: [{ path: configPath, text: `${JSON.stringify(config, null, 2)}\n` }],
    // type errors are the build check's business: tsc exits 2 when it reported them and still emitted
    prepare: translated.length === 0 ? [] : [{ argv: [...TSC_EXEC, '--pretty', 'false', '-p', configPath], env, cwd: rootAbs, timeoutMs: 5 * 60_000, network: 'none', purpose: 'build', okCodes: [0, 2] }],
    expect: [...translated, ...absent].map(f => ({ path: join(tree, emittedName(f)), source: `${prefix}${f}` })),
    run: { ...testSpec, cwd: tree, env: { ...testSpec.env, NODE_PATH: join(rootAbs, 'node_modules') }, network: 'none' },
  }
}

/** A tsc file name in the form the unit's files use: forward slashes, no leading `./`, lower case (a case-only difference counts as the same file, the stricter reading). */
const fileKey = (file: string): string => posix(file).replace(/^(?:\.\/)+/u, '').toLowerCase()

/** A `--listFiles` line: an absolute path of a source, declaration or JSON file, alone on its line. */
const LISTED_FILE = /^(?:[A-Za-z]:)?[\\/].*\.(?:[cm]?[jt]sx?|json)$/u
const DIAGNOSTIC_LINE = /\(\d+,\d+\): (?:error|warning) TS\d+: /u
/** Below the host's output cap (256 KiB) with room to spare: a longer listing may have been cut. */
const LISTING_LIMIT = 200 * 1024

/**
 * The unit files (relative to the target root) that the compiler did not read (R3-12 d). The build
 * check prints the program's files (`--listFiles`, absolute paths after the diagnostics); a unit
 * file is in the program when a listed path ends with it (case-insensitive, as `fileKey`). Nothing
 * is concluded, and the list is empty, when the output holds no listing (a compiler that never
 * built a program reports its own error, and older hosts or recorded outputs have no listing) or
 * when the listing may be cut (`truncated`, or output near the host's cap).
 */
export function notInProgram(out: CommandOutput, files: readonly string[]): string[] {
  if (out.truncated === true || out.timedOut === true || out.stdout.length > LISTING_LIMIT) return []
  const listed: string[] = []
  for (const raw of out.stdout.split(/\r?\n/u)) {
    const line = raw.trim()
    if (LISTED_FILE.test(line) && !DIAGNOSTIC_LINE.test(line)) listed.push(fileKey(line))
  }
  if (listed.length === 0) return []
  return files.filter(file => {
    const key = fileKey(file)
    return key.length > 0 && !listed.some(path => path.endsWith(`/${key}`))
  })
}

/**
 * The js->ts build verdict of one unit (`PairAdapter.buildVerdict`). The check is the whole
 * project (`tsc --noEmit -p tsconfig.json`), so with several units in flight another unit's
 * half-written `.ts`, or a parked unit's leftover, puts errors in files this unit cannot fix.
 * With `files` (the unit's target files, relative to the target root, where tsc runs and names
 * files from), only errors in those files and errors that name no file (configuration, such as
 * TS5xxx) count. An exit of 1 or 2 is still a pass when every error it reported is in another
 * unit's file; an exit with nothing parsed, a timeout or a missing compiler always fails. The
 * diagnostics returned are the unit's own (and file-less) ones. A unit file the compiler did not
 * read (`notInProgram`) fails the unit with a file-less `NOT_IN_PROJECT` error, whatever the exit
 * code: a clean exit says nothing about a file outside the program. The message names both causes
 * (the file was not written at that path, which the translator repairs; the project configuration
 * leaves it out, which it cannot), and the loop tells them apart. Without `files`: every error
 * counts and only exit 0 passes. Errors this unit causes in a verified unit's file are not this
 * check's to see: the integration build of the whole project catches them.
 */
export function jsTsBuildVerdict(out: CommandOutput, files?: readonly string[]): { ok: boolean; diagnostics: Diagnostic[] } {
  const all = parseTsc(out)
  if (files === undefined || files.length === 0 || out.timedOut === true) {
    return { ok: out.timedOut !== true && out.code === 0 && !all.some(d => d.level === 'error'), diagnostics: all }
  }
  const mine = new Set(files.map(fileKey))
  const own = (d: Diagnostic): boolean => {
    if (d.file === null) return true
    const key = fileKey(d.file)
    // an absolute name (another drive, or a host that prints full paths) matches by its tail
    return mine.has(key) || (/^(?:[a-z]:)?\//u.test(key) && [...mine].some(f => key.endsWith(`/${f}`)))
  }
  const diagnostics = all.filter(own)
  for (const file of notInProgram(out, files)) {
    diagnostics.push({
      level: 'error', code: NOT_IN_PROJECT, file: null, line: null, column: null,
      message: `${file} was not checked by the compiler: it is not in the TypeScript program. If the file was not written at exactly this path, write it there. If it exists, tsconfig.json leaves it out ("include" or "files" must cover it), which is a change to the project setup and not to this unit.`,
    })
  }
  const ownErrors = diagnostics.filter(d => d.level === 'error').length
  const otherErrors = all.filter(d => d.level === 'error' && !own(d)).length
  const ok = ownErrors === 0 && (out.code === 0 || ((out.code === 1 || out.code === 2) && otherErrors > 0))
  if (!ok && ownErrors === 0) {
    // nothing of the unit's own to show: say why the check failed
    const first = `${out.stderr}\n${out.stdout}`.split(/\r?\n/u).map(l => l.trim()).find(l => l.length > 0 && !LISTED_FILE.test(l))
    diagnostics.push({ level: 'error', message: (first ?? `tsc exited with code ${String(out.code)}`).slice(0, 400), code: null, file: null, line: null, column: null })
  }
  return { ok, diagnostics }
}

export const jsToTs: PairAdapter = {
  id: 'js->ts',
  label: { from: 'JavaScript', to: 'TypeScript' },
  sourceLangs: ['javascript'],
  targetLang: 'typescript',
  sourceExts: ['.js', '.mjs', '.cjs', '.jsx'],
  targetExts: ['.ts', '.mts', '.cts', '.tsx'],
  detectNames: { source: ['javascript', 'js', 'node'], target: ['typescript', 'ts'] },
  tools: TOOLS,
  ecosystem: 'npm',
  registries: REGISTRIES.npm,
  harness: 'test-suite',
  bridge: 'Stays JavaScript',
  lintTool: 'TypeScript strict',
  mappingDefaults: MAPPING,
  targetPath: (_module, sourceFile) => tsName(sourceFile),
  probe: found => toolchainReport(TOOLS, found),
  cacheEnv: workspace => cacheEnvFor(workspace, ['npm']),
  install: ctx => npmInstall(ctx, args => npm(ctx, args, 'build')),
  // --listFiles: the verdict checks that the unit's files are in the program (R3-12 d)
  build: ctx => tsc(ctx, ['--listFiles'], 'check'),
  test: ctx => ({ ...npm({ ...ctx, network: 'offline' }, ['test', '--silent'], 'test'), network: 'none' }),
  lint: ctx => tsc(ctx, ['--strict'], 'lint'),
  parseBuild: out => parseTsc(out),
  buildVerdict: (out, files) => jsTsBuildVerdict(out, files),
  parseTests: out => parseTestCounts(out),
  parseLint: out => { const diagnostics = parseTsc(out); return { warnings: diagnostics.length, diagnostics } },
  skeleton: () => [],
  scaffold: input => jsTsScaffold(input),
  testPlan: (ctx, files, emit) => jsTsTestPlan(ctx, files, emit),
  // one unit per file (a partly translated file cannot pass its tests) and no skeleton step: the
  // bridge is "Stays JavaScript", an untranslated file runs as it is; tool configuration files are
  // never planned (TOOL_CONFIG)
  planOptions: { unitScope: 'file', skeletons: false, langs: ['javascript'], exclude: [...TOOL_CONFIG] },
  compare: (expected, got, tolerance) => compareGolden(expected, got, tolerance ?? 0),
  unsafeIn: text => {
    let blocks = 0
    let justified = 0
    // `any` is counted on the code alone (R3-9: a comment that says ": any" or "as any", on one line
    // or inside a block comment, is no unsafe block). @ts-expect-error lives in a comment and the
    // justification is the `//` comment of the line, so both are read from the whole line.
    const lines = text.split(/\r?\n/u)
    const code = codeOf(text).split(/\r?\n/u)
    lines.forEach((line, i) => {
      const codeLine = code[i] ?? ''
      const anys = (codeLine.match(/\bas any\b|:\s*any\b/gu) ?? []).length
      const expect = /@ts-expect-error\b/u.test(line)
      blocks += anys + (expect ? 1 : 0)
      if (expect && /@ts-expect-error\s+\S/u.test(line)) justified++
      // codeOf cuts a line at its `//` comment, so what follows the code is that comment
      if (anys > 0 && /^\/\/\s*\S/u.test(line.slice(codeLine.length))) justified += anys
    })
    return { blocks, justified }
  },
  unsafeRule: 'Every use of the type any (": any" or "as any") and every @ts-expect-error counts as one unsafe block. A use of any is justified by a // comment on the same line that says why; @ts-expect-error is justified by a reason after it on the same line.',
}
