/**
 * The workspace summary the scorers read (MASTER-PLAN B.1): files and lines per language, build
 * files, test frameworks and whether AIDLC files exist. Built from a list of relative paths with
 * optional line counts, so it is pure and testable; `scan.ts` produces the list from disk. The
 * summary carries counts and file *names* only (never paths or contents), and only the per-language
 * counts ever reach a model (the borderline call).
 */

import { compileTable, DEFAULT_PAIR_TABLE } from './table.js'
import type { CompiledTable, PairTable } from './table.js'

export interface LanguageStat {
  id: string
  name: string
  files: number
  lines: number
  /** Some files of this language were not read before the budget ran out; lines are extrapolated. */
  estimated: boolean
}

export interface WorkspaceSummary {
  /** Where the path list came from. */
  source: 'git' | 'walk' | 'given'
  /** Paths looked at (at most the path cap). */
  paths: number
  /**
   * The listing stopped at the path cap or the time budget, or could not be read, so absence is
   * not proof. With `paths` 0 it means the scan learned nothing (it ran out of time before its
   * first path): the workspace is not known, not empty, and no size may be announced from it.
   */
  truncated: boolean
  /** Code languages, most lines first. */
  languages: LanguageStat[]
  code: { files: number; lines: number; estimated: boolean }
  /** Project file names seen (`CMakeLists.txt`, `Cargo.toml`, `*.csproj`), sorted, unique. */
  buildFiles: string[]
  /** Build systems those files stand for (`CMake`, `npm`), sorted, unique. */
  buildSystems: string[]
  testFrameworks: string[]
  /**
   * The package manifest at the workspace root (`package.json`, `Cargo.toml`, `App.csproj`) when
   * the workspace is one package: the root holds a manifest and no other folder does. Null when the
   * root holds none, when nested manifests make it a multi-package repository (a monorepo), or when
   * the listing was truncated (the nested manifests may not have been reached).
   * "Convert this package ..." then means the whole workspace (score.ts).
   */
  rootPackage: string | null
  aidlc: { present: boolean; taskFiles: number }
  elapsedMs: number
}

export interface PathEntry {
  /** Workspace-relative path, `/` or `\` separated. */
  path: string
  /** Counted lines, or null/undefined when the file was not read. */
  lines?: number | null
  /** The count is an estimate (a file over the read cap). */
  estimated?: boolean
}

export interface SummarizeOptions {
  table?: PairTable
  source?: WorkspaceSummary['source']
  truncated?: boolean
  elapsedMs?: number
  /** Dependency names from the root package manifest, for test frameworks. */
  dependencies?: readonly string[]
  /** Lines assumed per unread file when no file of that language was read. */
  defaultLinesPerFile?: number
}

/** Lines assumed for an unread file when no file of its language could be read. */
const DEFAULT_LINES_PER_FILE = 150

/** Project files and the build systems they stand for. `tsconfig.json` is a project file, not a build system. */
const BUILD_FILES: ReadonlyMap<string, string | null> = new Map([
  ['CMakeLists.txt', 'CMake'], ['compile_commands.json', 'CMake'], ['Makefile', 'Make'], ['GNUmakefile', 'Make'], ['makefile', 'Make'],
  ['meson.build', 'Meson'], ['setup.py', 'Python packaging'], ['pyproject.toml', 'Python packaging'], ['setup.cfg', 'Python packaging'],
  ['requirements.txt', null], ['package.json', 'npm'], ['Cargo.toml', 'Cargo'], ['go.mod', 'Go modules'], ['pom.xml', 'Maven'],
  ['build.gradle', 'Gradle'], ['build.gradle.kts', 'Gradle'], ['settings.gradle', 'Gradle'], ['settings.gradle.kts', 'Gradle'],
  ['BUILD', 'Bazel'], ['BUILD.bazel', 'Bazel'], ['WORKSPACE', 'Bazel'], ['MODULE.bazel', 'Bazel'], ['Package.swift', 'SwiftPM'],
  ['build.zig', 'Zig'], ['mix.exs', 'Mix'], ['Gemfile', 'Bundler'], ['composer.json', 'Composer'], ['build.sbt', 'sbt'],
  ['configure.ac', 'Autotools'], ['SConstruct', 'SCons'], ['premake5.lua', 'Premake'], ['xmake.lua', 'xmake'], ['pubspec.yaml', 'Pub'],
  ['stack.yaml', 'Stack'], ['dune-project', 'Dune'], ['rebar.config', 'Rebar'], ['project.clj', 'Leiningen'], ['deps.edn', 'Clojure CLI'],
  ['Project.toml', 'Pkg'], ['tsconfig.json', null], ['deno.json', 'Deno'],
])
/**
 * Manifests that make a folder one package (a library or an app with its own name and version).
 * `Gemfile`, `requirements.txt` and lock files are not: they list dependencies of whatever is there.
 */
const PACKAGE_MANIFESTS: ReadonlySet<string> = new Set([
  'package.json', 'Cargo.toml', 'pyproject.toml', 'setup.py', 'setup.cfg', 'go.mod', 'composer.json', 'pom.xml',
  'build.gradle', 'build.gradle.kts', 'Package.swift', 'mix.exs', 'pubspec.yaml', 'deno.json', 'Project.toml',
  'dune-project', 'build.sbt', 'project.clj', 'deps.edn', 'rebar.config', 'stack.yaml',
])
const PACKAGE_MANIFEST_EXTS: ReadonlySet<string> = new Set(['.csproj', '.fsproj', '.vbproj', '.gemspec', '.cabal'])
const BUILD_EXTS: ReadonlyMap<string, string> = new Map([
  ['.sln', 'MSBuild'], ['.csproj', 'MSBuild'], ['.vcxproj', 'MSBuild'], ['.fsproj', 'MSBuild'], ['.vbproj', 'MSBuild'],
  ['.cabal', 'Cabal'], ['.xcodeproj', 'Xcode'],
])
/** Directories whose contents are never counted (dependencies and build output a listing may still hold). */
const IGNORED_DIRS: ReadonlySet<string> = new Set([
  'node_modules', 'bower_components', 'target', 'dist', 'build', 'out', 'obj', 'bin', '.git', '.hg', '.svn',
  '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', '.next', '.nuxt', '.cache', '.gradle',
  '.idea', '.vs', '.vscode', '.cortex', 'Pods', 'DerivedData', 'cmake-build-debug', 'cmake-build-release',
])

const TEST_PATHS: readonly (readonly [RegExp, string])[] = [
  [/(?:^|\/)(?:gtest|googletest|gmock)(?:\/|$)|_unittest\.(?:cc|cpp)$|(?:^|\/)gtest[^/]*\.h$/u, 'GoogleTest'],
  [/(?:^|\/)catch2?(?:\/|\.hpp$|\.h$)/iu, 'Catch2'],
  [/(?:^|\/)doctest\.h$/u, 'doctest'],
  [/(?:^|\/)jest\.config\.[cm]?[jt]s$/u, 'Jest'],
  [/(?:^|\/)vitest\.config\.[cm]?[jt]s$/u, 'Vitest'],
  [/(?:^|\/)\.mocharc(?:\.[a-z]+)?$/u, 'Mocha'],
  [/(?:^|\/)karma\.conf\.[jt]s$/u, 'Karma'],
  [/(?:^|\/)playwright\.config\.[jt]s$/u, 'Playwright'],
  [/(?:^|\/)(?:pytest\.ini|conftest\.py)$/u, 'pytest'],
  [/(?:^|\/)test_[^/]+\.py$|_test\.py$/u, 'Python tests'],
  [/_test\.go$/u, 'Go test'],
  [/(?:^|\/)src\/test\/(?:java|kotlin)\//u, 'JUnit'],
  [/(?:^|\/)phpunit\.xml(?:\.dist)?$/u, 'PHPUnit'],
  [/(?:^|\/)\.rspec$|_spec\.rb$/u, 'RSpec'],
  [/\.(?:test|spec)\.[cm]?[jt]sx?$/u, 'JavaScript tests'],
  [/(?:^|\/)tests\/[^/]+\.rs$/u, 'Cargo tests'],
]
/** One cheap test before the list above: a path that names none of these words matches no entry. */
const TEST_HINT = /test|spec|gtest|gmock|catch|doctest|jest|mocha|karma|playwright|conftest|phpunit|rspec/iu
const TEST_DEPENDENCIES:ReadonlyMap<string, string> = new Map([
  ['jest', 'Jest'], ['vitest', 'Vitest'], ['mocha', 'Mocha'], ['jasmine', 'Jasmine'], ['karma', 'Karma'], ['ava', 'AVA'],
  ['@playwright/test', 'Playwright'], ['cypress', 'Cypress'], ['@testing-library/react', 'React Testing Library'],
])

const C_HEADER = '.h'

/** Normalized relative path: `/` separators, no leading `./`. */
export function normalizePath(path: string): string {
  let out = path.includes('\\') ? path.replace(/\\/gu, '/') : path
  while (out.startsWith('./')) out = out.slice(2)
  return out
}

/** True when a path runs through an ignored or a dot directory (the walk skips both, so git listings agree). */
export function isIgnoredPath(path: string): boolean {
  let start = 0
  for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', start)) {
    const dir = path.slice(start, slash)
    if (dir.startsWith('.') || IGNORED_DIRS.has(dir)) return true
    start = slash + 1
  }
  return false
}

function extOf(base: string): string {
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

interface Tally { files: number; lines: number; counted: number; countedLines: number; estimated: boolean }

/** Aggregates a path list into a summary. Pure; linear in the number of entries. */
export function summarizeEntries(entries: Iterable<PathEntry>, options: SummarizeOptions = {}): WorkspaceSummary {
  const compiled: CompiledTable = compileTable(options.table ?? DEFAULT_PAIR_TABLE)
  const fallback = options.defaultLinesPerFile ?? DEFAULT_LINES_PER_FILE
  const tallies = new Map<string, Tally>()
  const headers: Tally = { files: 0, lines: 0, counted: 0, countedLines: 0, estimated: false }
  const buildFiles = new Set<string>()
  const buildSystems = new Set<string>()
  const tests = new Set<string>()
  let paths = 0
  let aidlcPresent = false
  let taskFiles = 0
  const rootManifests: string[] = []
  let nestedManifests = 0
  const add = (tally: Tally, entry: PathEntry): void => {
    tally.files += 1
    if (typeof entry.lines === 'number' && Number.isFinite(entry.lines) && entry.lines >= 0) {
      tally.counted += 1
      tally.countedLines += entry.lines
      if (entry.estimated) tally.estimated = true
    }
  }
  for (const raw of entries) {
    const path = normalizePath(raw.path)
    if (path === '' || isIgnoredPath(path)) continue
    paths += 1
    const slash = path.lastIndexOf('/')
    const base = slash === -1 ? path : path.slice(slash + 1)
    if (path.startsWith('aidlc/') || path === 'aidlc.config.toml') {
      aidlcPresent = true
      if (/^aidlc\/tasks\/(?:[^/]+\/)*task-[^/]*\.md$/u.test(path)) taskFiles += 1
    }
    const build = BUILD_FILES.get(base)
    const ext = extOf(base)
    if (build !== undefined) {
      buildFiles.add(base)
      if (build !== null) buildSystems.add(build)
    } else {
      const byExt = BUILD_EXTS.get(ext)
      if (byExt !== undefined) { buildFiles.add(`*${ext}`); buildSystems.add(byExt) }
      // An Xcode project is a directory; its files show up as `App.xcodeproj/project.pbxproj`.
      else if (base === 'project.pbxproj' && path.includes('.xcodeproj/')) { buildFiles.add('*.xcodeproj'); buildSystems.add('Xcode') }
    }
    if (PACKAGE_MANIFESTS.has(base) || PACKAGE_MANIFEST_EXTS.has(ext)) {
      if (slash === -1) rootManifests.push(base)
      else nestedManifests += 1
    }
    if (TEST_HINT.test(path)) for (const [pattern, name] of TEST_PATHS) if (pattern.test(path)) tests.add(name)
    if (ext === C_HEADER) { add(headers, raw); continue }
    const language = compiled.extToLanguage.get(ext)
    if (language === undefined) continue
    let tally = tallies.get(language)
    if (!tally) { tally = { files: 0, lines: 0, counted: 0, countedLines: 0, estimated: false }; tallies.set(language, tally) }
    add(tally, raw)
  }
  for (const dependency of options.dependencies ?? []) {
    const name = TEST_DEPENDENCIES.get(dependency)
    if (name) tests.add(name)
  }
  // `.h` headers belong to C++ when the workspace has at least as many C++ sources as C sources.
  if (headers.files > 0) {
    const cpp = tallies.get('cpp')?.files ?? 0
    const c = tallies.get('c')?.files ?? 0
    const owner = cpp >= c && (cpp > 0 || c === 0) ? 'cpp' : 'c'
    const tally = tallies.get(owner) ?? { files: 0, lines: 0, counted: 0, countedLines: 0, estimated: false }
    tally.files += headers.files
    tally.counted += headers.counted
    tally.countedLines += headers.countedLines
    tally.estimated ||= headers.estimated
    tallies.set(owner, tally)
  }
  const languages: LanguageStat[] = []
  let codeFiles = 0
  let codeLines = 0
  let codeEstimated = false
  for (const [id, tally] of tallies) {
    const unread = tally.files - tally.counted
    const perFile = tally.counted > 0 ? tally.countedLines / tally.counted : fallback
    const lines = Math.round(tally.countedLines + unread * perFile)
    const estimated = tally.estimated || unread > 0
    languages.push({ id, name: compiled.byId.get(id)?.name ?? id, files: tally.files, lines, estimated })
    codeFiles += tally.files
    codeLines += lines
    codeEstimated ||= estimated
  }
  languages.sort((a, b) => b.lines - a.lines || b.files - a.files || (a.id < b.id ? -1 : 1))
  return {
    source: options.source ?? 'given',
    paths,
    truncated: options.truncated ?? false,
    languages,
    code: { files: codeFiles, lines: codeLines, estimated: codeEstimated },
    buildFiles: [...buildFiles].sort(),
    buildSystems: [...buildSystems].sort(),
    testFrameworks: [...tests].sort(),
    // A listing cut short may not have reached the nested manifests (`packages/*/package.json`
    // sorts after the root one): absence is not proof, so a truncated listing never claims one package.
    rootPackage: options.truncated !== true && nestedManifests === 0 ? (rootManifests.sort()[0] ?? null) : null,
    aidlc: { present: aidlcPresent, taskFiles },
    elapsedMs: options.elapsedMs ?? 0,
  }
}

/** Files and lines of the given language ids in a summary. */
export function statsOf(summary: WorkspaceSummary, ids: readonly string[]): { files: number; lines: number } {
  let files = 0
  let lines = 0
  for (const language of summary.languages) {
    if (ids.includes(language.id)) { files += language.files; lines += language.lines }
  }
  return { files, lines }
}

/** True when a project file name (or a `*.ext` pattern) is in the summary. */
export function hasProjectFile(summary: WorkspaceSummary, names: readonly string[]): boolean {
  return names.some(name => summary.buildFiles.includes(name))
}
