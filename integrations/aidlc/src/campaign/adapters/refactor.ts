/**
 * Large in-language refactor (`refactor:in-place`, B.6): units are change sites found by code
 * search, the build check is the project's own build, equivalence is the project's existing tests,
 * each change site validated before the next. The project kind is detected from its files.
 *
 * npm install rule (B.4, offline first, same as `js->ts` through `npmInstall`): no install when
 * `node_modules` is already present (`ctx.vendor !== null`), since `npm ci` deletes it before
 * resolving and the workspace-local npm cache is empty, so an offline run would wipe a working tree
 * and fail with ENOTCACHED; `npm ci --ignore-scripts` with a lock file and no `node_modules`;
 * `npm install --ignore-scripts` in fetch mode with neither.
 */

import { join } from 'node:path'
import type { Ecosystem } from '../network.js'
import { REGISTRIES, networkFlags } from '../network.js'
import type { SymbolIndex, SourceFile } from '../types.js'
import { npmInstall } from './js-ts.js'
import { RUST_UNSAFE_RULE, cacheEnvFor, compareGolden, parseCargoJson, parseGo, parseTestCounts, parseTsc, rustUnsafe, toolchainReport } from './shared.js'
import type { BuildContext, CommandOutput, CommandSpec, Diagnostic, PairAdapter, ToolSpec } from './types.js'

export type ProjectKind = 'npm' | 'cargo' | 'go' | 'python' | 'cmake' | 'make' | 'unknown'

/** The project kind from the workspace's file list. */
export function detectProject(paths: readonly string[]): ProjectKind {
  const top = new Set(paths.map(p => p.replace(/\\/gu, '/')).filter(p => !p.includes('/')))
  if (top.has('Cargo.toml')) return 'cargo'
  if (top.has('go.mod')) return 'go'
  if (top.has('package.json')) return 'npm'
  if (top.has('pyproject.toml') || top.has('setup.py') || top.has('setup.cfg')) return 'python'
  if (top.has('CMakeLists.txt')) return 'cmake'
  if (top.has('Makefile') || top.has('makefile')) return 'make'
  return 'unknown'
}

const ECOSYSTEM: Readonly<Record<ProjectKind, Ecosystem | null>> = { npm: 'npm', cargo: 'cargo', go: 'go', python: 'pip', cmake: null, make: null, unknown: null }

/** Definitions whose text matches the refactor's search pattern: the change sites (units). */
export function changeSites(index: SymbolIndex, files: readonly SourceFile[], pattern: RegExp): string[] {
  const texts = new Map(files.map(f => [f.path, f.text]))
  const flags = pattern.flags.replace(/g/gu, '')
  const re = new RegExp(pattern.source, flags)
  return index.definitions.filter(d => d.parent === null && re.test((texts.get(d.file) ?? '').slice(d.startIndex, d.endIndex))).map(d => d.id)
}

export function refactorAdapter(kind: ProjectKind): PairAdapter {
  const ecosystem = ECOSYSTEM[kind]
  const tool = (name: string, probe: string[], hint: string): ToolSpec => ({ name, probe, purpose: 'builds and tests the project', role: 'target', hint })
  const tools: ToolSpec[] = kind === 'cargo' ? [tool('cargo', ['cargo', '--version'], 'Install Rust with rustup (https://rustup.rs).')]
    : kind === 'go' ? [tool('go', ['go', 'version'], 'Install Go (https://go.dev/dl).')]
      : kind === 'npm' ? [tool('npm', ['npm', '--version'], 'Install Node.js (https://nodejs.org).')]
        : kind === 'python' ? [tool('python', ['python', '--version'], 'Install Python 3.11 or newer.')]
          : kind === 'cmake' ? [tool('cmake', ['cmake', '--version'], 'Install CMake and a C++ compiler.')]
            : kind === 'make' ? [tool('make', ['make', '--version'], 'Install make and a compiler.')] : []
  const command = (ctx: BuildContext, argv: string[], purpose: CommandSpec['purpose'], net: boolean): CommandSpec => {
    const flags = ecosystem !== null && net ? networkFlags(ecosystem, ctx.network, { lock: ctx.lock, vendor: ctx.vendor }) : { args: [], env: {} }
    const caches = ecosystem === null ? {} : cacheEnvFor(ctx.workspace, [ecosystem])
    return { argv: [...argv, ...flags.args], env: { ...caches, ...flags.env }, cwd: join(ctx.workspace, ctx.targetRoot), timeoutMs: 15 * 60_000, network: net ? ctx.network : 'none', purpose }
  }
  const parse = (out: CommandOutput): Diagnostic[] => {
    const diags = kind === 'cargo' ? parseCargoJson(out) : kind === 'go' ? parseGo(out) : kind === 'npm' ? parseTsc(out) : []
    if (diags.length === 0 && out.code !== 0 && out.code !== null) return [{ level: 'error', message: (out.stderr.trim().split(/\r?\n/u)[0] ?? 'build failed').slice(0, 400), code: null, file: null, line: null, column: null }]
    return diags
  }
  return {
    id: 'refactor:in-place',
    label: { from: 'current code', to: 'refactored code' },
    sourceLangs: ['c', 'cpp', 'rust', 'javascript', 'typescript', 'python', 'go'],
    targetLang: null,
    sourceExts: [],
    targetExts: [],
    detectNames: { source: [], target: [] },
    tools,
    ecosystem,
    registries: ecosystem === null ? [] : REGISTRIES[ecosystem],
    harness: 'test-suite',
    bridge: null,
    lintTool: null,
    mappingDefaults: [],
    targetPath: (_m, sourceFile) => sourceFile,
    probe: found => toolchainReport(tools, found),
    cacheEnv: workspace => (ecosystem === null ? {} : cacheEnvFor(workspace, [ecosystem])),
    install: ctx => (kind === 'npm' ? npmInstall(ctx, args => command(ctx, ['npm', ...args], 'build', true)) : null),
    build: ctx => kind === 'cargo' ? command(ctx, ['cargo', 'build', '--message-format=json'], 'build', true)
      : kind === 'go' ? command(ctx, ['go', 'build', './...'], 'build', true)
        : kind === 'npm' ? command(ctx, ['npm', 'run', 'build', '--if-present'], 'build', false)
          : kind === 'python' ? command(ctx, ['python', '-m', 'compileall', '-q', '.'], 'build', false)
            : kind === 'cmake' ? command(ctx, ['cmake', '--build', 'build'], 'build', false)
              : command(ctx, ['make'], 'build', false),
    test: ctx => kind === 'cargo' ? command(ctx, ['cargo', 'test'], 'test', true)
      : kind === 'go' ? command(ctx, ['go', 'test', './...'], 'test', true)
        : kind === 'npm' ? command(ctx, ['npm', 'test', '--silent'], 'test', false)
          : kind === 'python' ? command(ctx, ['python', '-m', 'pytest', '-q'], 'test', false)
            : kind === 'cmake' ? command(ctx, ['ctest', '--test-dir', 'build', '--output-on-failure'], 'test', false)
              : command(ctx, ['make', 'test'], 'test', false),
    lint: () => null,
    parseBuild: parse,
    parseTests: out => parseTestCounts(out),
    parseLint: () => ({ warnings: 0, diagnostics: [] }),
    skeleton: () => [],
    compare: (expected, got, tolerance) => compareGolden(expected, got, tolerance ?? 0),
    unsafeIn: text => (kind === 'cargo' ? rustUnsafe(text) : { blocks: 0, justified: 0 }),
    unsafeRule: kind === 'cargo' ? RUST_UNSAFE_RULE : 'Nothing in this language is counted as an unsafe block.',
  }
}
