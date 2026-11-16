/**
 * C and C++ to Rust (B.6). Build check: `cargo check --message-format=json` (structured
 * diagnostics); review: Clippy with warnings denied and the unsafe budget; equivalence: golden I/O
 * through the unit's two harness entries (a compiled C++ driver and a Rust driver crate, see
 * `harness-recipes.ts`). A parked unit is not translated and is listed with its reason; this
 * version writes no bridge code (the `bridge` label names what a person would add). Offline first per B.4: `--frozen` with a
 * `Cargo.lock`, `--offline` otherwise until a fetch is allowed and needed.
 *
 * Scaffold (R3-8): the build is `cargo check --manifest-path <target root>/Cargo.toml`, and no role
 * may write a manifest or the crate root, so the pair adds them itself after approval, when they are
 * missing: `Cargo.toml` (a library crate named after the target folder, edition 2021, no
 * dependencies), `src/lib.rs` with one `pub mod` line per planned module, and an empty file for
 * each planned module so the crate builds before the first unit is translated (the module's
 * skeleton unit writes over it). The design lists them. An existing manifest or crate root is never
 * replaced: a crate root the project already has must name the modules itself.
 */

import { join } from 'node:path'
import { cppRustHarnessRecipe } from '../harness-recipes.js'
import { REGISTRIES, networkFlags } from '../network.js'
import { RUST_UNSAFE_RULE, cacheEnvFor, compareGolden, parseCargoJson, parseTestCounts, posixPath, projectName, rootPrefix, rustUnsafe, toolchainReport } from './shared.js'
import type { BuildContext, CommandSpec, FileEdit, MappingRule, PairAdapter, ScaffoldFile, ScaffoldInput, SkeletonModule, ToolSpec } from './types.js'

const RUSTUP = 'Install Rust with rustup (https://rustup.rs), then start the campaign again.'
const CXX = 'Install a C++ compiler (Visual Studio Build Tools, LLVM clang or GCC) to capture the original behaviour.'

const TOOLS: ToolSpec[] = [
  { name: 'cargo', probe: ['cargo', '--version'], purpose: 'builds and tests the Rust target', role: 'target', hint: RUSTUP },
  { name: 'rustc', probe: ['rustc', '--version'], purpose: 'compiles the Rust target', role: 'target', hint: RUSTUP },
  { name: 'cargo-clippy', probe: ['cargo', 'clippy', '--version'], purpose: 'lints the Rust target', role: 'lint', hint: 'Install Clippy with `rustup component add clippy`.' },
  { name: 'g++', probe: ['g++', '--version'], purpose: 'builds the C++ source to capture behaviour', role: 'source', hint: CXX },
  { name: 'clang++', probe: ['clang++', '--version'], purpose: 'builds the C++ source to capture behaviour', role: 'source', hint: CXX },
  { name: 'cl', probe: ['cl'], purpose: 'builds the C++ source to capture behaviour', role: 'source', hint: CXX },
]

const MAPPING: MappingRule[] = [
  { id: 'errors', source: 'C++ exceptions', target: 'Result<T, E> with a crate-level error enum', check: { kind: 'grep', pattern: '\\bpanic!\\(|\\.unwrap\\(\\)', description: 'no panic! or unwrap() where the source threw' } },
  { id: 'vector', source: 'std::vector<T>', target: 'Vec<T>', check: { kind: 'review', pattern: null, description: 'collections use Vec, slices and iterators' } },
  { id: 'owning-pointers', source: 'raw owning pointers', target: 'Box<T> or Vec<T>', check: { kind: 'grep', pattern: '\\*mut |\\*const ', description: 'no raw pointers outside an unsafe FFI boundary' } },
  { id: 'shared', source: 'shared_ptr', target: 'Rc<T> or Arc<T>', check: { kind: 'review', pattern: null, description: 'shared ownership is explicit' } },
  { id: 'globals', source: 'globals', target: 'static with OnceLock or LazyLock', check: { kind: 'grep', pattern: '\\bstatic mut\\b', description: 'no static mut' } },
  { id: 'templates', source: 'templates', target: 'generics or monomorphised copies', check: { kind: 'review', pattern: null, description: 'every instantiation in use compiles' } },
  { id: 'macros', source: 'preprocessor macros', target: 'const fn or macro_rules!', check: { kind: 'review', pattern: null, description: 'macro-heavy units keep their control flow' } },
  { id: 'overflow', source: 'integer wraparound the source relies on', target: 'wrapping_* operations', check: { kind: 'lint', pattern: 'clippy::arithmetic_side_effects', description: 'arithmetic that may overflow is explicit' } },
  { id: 'strings', source: 'std::string and char*', target: 'String and &str', check: { kind: 'grep', pattern: '\\bCString\\b|\\bCStr\\b', description: 'C strings only at the FFI boundary' } },
]

/**
 * File stems a Rust module cannot have: keywords (a `mod` line would not parse) and the names Cargo
 * gives a meaning to (`lib` is the crate root, `main` a binary, `mod` a folder module).
 */
const RESERVED_STEMS: ReadonlySet<string> = new Set([
  'lib', 'main', 'mod',
  'as', 'break', 'const', 'continue', 'crate', 'else', 'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'move', 'mut',
  'pub', 'ref', 'return', 'self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while', 'async', 'await', 'dyn',
  'abstract', 'become', 'box', 'do', 'final', 'gen', 'macro', 'override', 'priv', 'try', 'typeof', 'unsized', 'virtual', 'yield',
])

/**
 * The Rust module (and file stem) of a source module, in snake case; a reserved stem gets a
 * trailing underscore. The plan names a module by its file stem, and by its whole path when two
 * modules share a stem (`net/util` and `io/util`): every part of such a name is kept and joined
 * with `_` (`net_util`, `io_util`), so two modules never share one target file.
 */
export function rustModuleFile(module: string): string {
  const parts = module.replace(/\\/gu, '/').split('/').filter(p => p.length > 0 && p !== '.' && p !== '..')
  const stem = parts.map(p => p.replace(/[^A-Za-z0-9_]/gu, '_')).join('_').replace(/^(\d)/u, '_$1').toLowerCase()
  return RESERVED_STEMS.has(stem) || stem === '_' || stem.length === 0 ? `${stem}_` : stem
}
const moduleFile = rustModuleFile

/** Package names Cargo refuses or that shadow a built-in crate. */
const RESERVED_PACKAGES: ReadonlySet<string> = new Set(['test', 'core', 'std', 'alloc', 'proc_macro', 'proc-macro', 'build', 'deps', 'examples', 'incremental', 'con', 'prn', 'aux', 'nul'])

/** A valid Cargo package name from a folder name: lower case, letters, digits, `-` and `_`, a letter first. */
function packageName(raw: string): string {
  const name = raw.toLowerCase().replace(/[^a-z0-9_-]/gu, '_').replace(/^[_-]+|[_-]+$/gu, '')
  if (name.length === 0) return 'translated'
  if (/^\d/u.test(name)) return `crate_${name}`
  return RESERVED_PACKAGES.has(name) || RESERVED_STEMS.has(name) ? `${name}_rs` : name
}

/**
 * The Cargo project a fresh target needs before its first build (R3-8; see the header). Returns
 * only the files that are missing, relative to the target root:
 * - `Cargo.toml`: a library crate, edition 2021, no dependencies; with `[workspace]` when a folder
 *   above the target root has a `Cargo.toml` of its own, so Cargo does not read this crate as a
 *   member of that workspace;
 * - `src/lib.rs`: one `pub mod` line per planned module, in name order;
 * - `src/<module>.rs` for each planned module (`placeholder`), so the `mod` lines resolve before
 *   the module's skeleton unit runs.
 * The module files are the adapter's own `targetPath` of each module (`ScaffoldInput.modules`; from
 * the source file stems when the host does not pass them, which gives the same files).
 */
export function cppRustScaffold(input: ScaffoldInput): ScaffoldFile[] {
  const prefix = rootPrefix(input.targetRoot)
  const existing = new Set(input.existing.map(posixPath))
  const has = (rel: string): boolean => existing.has(`${prefix}${rel}`)
  const stems = new Set<string>()
  if (input.modules !== undefined) {
    for (const m of input.modules) stems.add(moduleFile(m.name))
  } else {
    // exactly one extension comes off, as the plan does (`stem` in util.ts): a header pairs with its
    // source of the same stem, a header on its own is a module too, and `vec.math.h` is module `vec.math`
    // (the last path part only: without the plan nothing says which stems are shared)
    for (const file of input.sourceFiles) stems.add(moduleFile(posixPath(file).replace(/^.*\//u, '').replace(/\.[A-Za-z0-9+]+$/u, '')))
  }
  const modules = [...stems].sort()
  const out: ScaffoldFile[] = []
  if (!has('Cargo.toml')) {
    const parts = prefix.split('/').filter(p => p.length > 0)
    const nested = parts.some((_, i) => existing.has(`${parts.slice(0, i).map(p => `${p}/`).join('')}Cargo.toml`))
    const lines = [
      '[package]', `name = "${packageName(projectName(input, 'translated'))}"`, 'version = "0.1.0"', 'edition = "2021"', '',
      '[lib]', 'path = "src/lib.rs"', '', '[dependencies]',
      ...nested ? ['', '# This crate is its own workspace: it is not a member of the workspace above it.', '[workspace]'] : [],
      '',
    ]
    out.push({ path: 'Cargo.toml', text: lines.join('\n'), why: 'Cargo builds a Rust crate from its manifest and the target has none, so a minimal one is added before the first build: a library crate, edition 2021, no dependencies.' })
  }
  if (!has('src/lib.rs')) {
    const lines = ['//! Crate root: one module per translated source module.', '', ...modules.map(m => `pub mod ${m};`), '']
    out.push({ path: 'src/lib.rs', text: lines.join('\n'), why: 'The crate root names every planned module, so each translated module is compiled as part of the crate.' })
  }
  for (const m of modules) {
    if (has(`src/${m}.rs`)) continue
    out.push({
      path: `src/${m}.rs`, placeholder: true,
      text: `//! Module \`${m}\`: not translated yet. Its skeleton unit writes this file.\n`,
      why: 'An empty file for a planned module, so the crate builds before the module is translated; the unit that owns the file writes over it.',
    })
  }
  return out
}

function cargo(ctx: BuildContext, sub: string[], purpose: CommandSpec['purpose'], extra: string[] = []): CommandSpec {
  const net = networkFlags('cargo', ctx.network, { lock: ctx.lock, vendor: ctx.vendor })
  return {
    argv: ['cargo', ...sub, '--manifest-path', join(ctx.targetRoot, 'Cargo.toml'), '--target-dir', join(ctx.targetRoot, 'target'), ...net.args, ...extra],
    env: { ...cacheEnvFor(ctx.workspace, ['cargo']), ...net.env, CARGO_TERM_COLOR: 'never' },
    cwd: ctx.workspace, timeoutMs: 10 * 60_000, network: ctx.network, purpose,
  }
}

export const cppToRust: PairAdapter = {
  id: 'cpp->rust',
  label: { from: 'C++', to: 'Rust' },
  sourceLangs: ['cpp', 'c'],
  targetLang: 'rust',
  sourceExts: ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx'],
  targetExts: ['.rs'],
  detectNames: { source: ['c++', 'cpp', 'cxx', 'c'], target: ['rust', 'rs'] },
  tools: TOOLS,
  ecosystem: 'cargo',
  registries: REGISTRIES.cargo,
  harness: 'golden',
  bridge: 'FFI stub',
  lintTool: 'Clippy',
  mappingDefaults: MAPPING,
  targetPath: module => `src/${moduleFile(module)}.rs`,
  probe: found => toolchainReport(TOOLS, found),
  cacheEnv: workspace => cacheEnvFor(workspace, ['cargo']),
  install: () => null,
  build: ctx => cargo(ctx, ['check', '--message-format=json'], 'check'),
  test: ctx => cargo(ctx, ['test'], 'test'),
  lint: ctx => cargo(ctx, ['clippy', '--message-format=json'], 'lint', ['--', '-D', 'warnings']),
  parseBuild: out => parseCargoJson(out),
  parseTests: out => parseTestCounts(out),
  parseLint: out => {
    const diagnostics = parseCargoJson(out).filter(d => d.level === 'warning' || (d.code ?? '').startsWith('clippy::'))
    return { warnings: diagnostics.length, diagnostics }
  },
  scaffold: input => cppRustScaffold(input),
  harnessRecipe: input => cppRustHarnessRecipe(input),
  skeleton: (m: SkeletonModule): FileEdit[] => {
    const file = moduleFile(m.module)
    const lines = [
      `//! Module \`${file}\`: translated from the source module \`${m.module}\` unit by unit.`,
      '//! Each function below is a slot: its signature is fixed by the skeleton unit, its body by its own unit.',
      '',
      ...m.types.map(t => `// type ${t}: defined by the skeleton unit`),
      ...m.functions.map(f => `// ${f.container !== null ? `${f.container}::` : ''}${f.name}: ${f.signature.replace(/\s+/gu, ' ')}`),
      '',
    ]
    return [{ path: `src/${file}.rs`, text: lines.join('\n') }]
  },
  compare: (expected, got, tolerance) => compareGolden(expected, got, tolerance ?? 0),
  unsafeIn: text => rustUnsafe(text),
  unsafeRule: RUST_UNSAFE_RULE,
}
