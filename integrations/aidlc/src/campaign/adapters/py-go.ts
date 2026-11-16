/**
 * Python to Go (B.6). Build check: `go build ./...` and `go vet ./...`; equivalence: an
 * out-of-process differential run over golden JSON (the Python function and the Go function read
 * the same inputs, outputs are compared canonically). A parked unit is not translated and is
 * listed with its reason; this version writes no bridge code (the `bridge` label names what a
 * person would add). Offline first per B.4: `GOFLAGS=-mod=vendor` with a vendor folder,
 * `GOPROXY=off` with a `go.sum`.
 *
 * Scaffold (R3-8): `go build ./...` needs a `go.mod` at the target root and no role may write one,
 * so the pair adds a minimal one after approval when it is missing (the module named after the
 * target folder, no requirements); the design lists it. Packages are folders, so nothing names the
 * planned modules. The default target folder is `go`, a module path Go reserves (every command
 * refuses such a go.mod), so a reserved name is never written: see `pyGoScaffold`.
 */

import { join } from 'node:path'
import { pyGoHarnessRecipe } from '../harness-recipes.js'
import { REGISTRIES, networkFlags } from '../network.js'
import { cacheEnvFor, compareGolden, parseGo, parseTestCounts, posixPath, projectName, rootPrefix, toolchainReport } from './shared.js'
import type { BuildContext, CommandSpec, FileEdit, MappingRule, PairAdapter, ScaffoldFile, ScaffoldInput, SkeletonModule, ToolSpec } from './types.js'

const GO = 'Install Go 1.22 or newer (https://go.dev/dl), then start the campaign again.'
const PY = 'Install Python 3.11 or newer to capture the original behaviour.'
const TOOLS: ToolSpec[] = [
  { name: 'go', probe: ['go', 'version'], purpose: 'builds, vets and tests the Go target', role: 'target', hint: GO },
  { name: 'python', probe: ['python', '--version'], purpose: 'runs the Python source to capture behaviour', role: 'source', hint: PY },
  { name: 'python3', probe: ['python3', '--version'], purpose: 'runs the Python source to capture behaviour', role: 'source', hint: PY },
  { name: 'py', probe: ['py', '-3', '--version'], purpose: 'runs the Python source to capture behaviour', role: 'source', hint: PY },
]
const MAPPING: MappingRule[] = [
  { id: 'errors', source: 'exceptions', target: 'error return values', check: { kind: 'grep', pattern: '\\bpanic\\(', description: 'no panic where the source raised' } },
  { id: 'none', source: 'None', target: 'nil or the zero value, explicit', check: { kind: 'review', pattern: null, description: 'every None path has a Go equivalent' } },
  { id: 'collections', source: 'list and dict', target: 'slices and maps (with sorted iteration where order matters)', check: { kind: 'review', pattern: null, description: 'dict order differences are handled' } },
  { id: 'dynamic', source: 'dynamic typing', target: 'concrete types, interfaces or generics', check: { kind: 'grep', pattern: '\\binterface\\{\\}|\\bany\\b', description: 'no empty interface beyond the budget' } },
  { id: 'with', source: 'with blocks', target: 'defer', check: { kind: 'review', pattern: null, description: 'resources are released on every path' } },
  { id: 'ints', source: 'arbitrary-precision int', target: 'int64 or math/big where values can grow', check: { kind: 'review', pattern: null, description: 'no silent overflow' } },
]

function goCmd(ctx: BuildContext, args: string[], purpose: CommandSpec['purpose']): CommandSpec {
  const net = networkFlags('go', ctx.network, { lock: ctx.lock, vendor: ctx.vendor })
  return { argv: ['go', ...args], env: { ...cacheEnvFor(ctx.workspace, ['go']), ...net.env, GOTOOLCHAIN: 'local', GOTELEMETRY: 'off' }, cwd: join(ctx.workspace, ctx.targetRoot), timeoutMs: 10 * 60_000, network: ctx.network, purpose }
}
/** The 25 Go keywords: none can be a package name (`package type` does not parse). */
const GO_KEYWORDS: ReadonlySet<string> = new Set([
  'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import',
  'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var',
])
/**
 * Names that parse but that Go gives another meaning: `main` is a program, not a package another
 * file can import; `init` cannot be imported; a folder named `testdata` or `vendor` is skipped or
 * read as vendored code by `go build ./...`.
 */
const GO_SPECIAL: ReadonlySet<string> = new Set(['main', 'init', 'testdata', 'vendor'])
/** File name endings the go command reads as a build constraint (`_GOOS`, `_GOARCH`) or as a test file (`_test`). */
const GO_FILE_SUFFIXES: ReadonlySet<string> = new Set([
  'test',
  'aix', 'android', 'darwin', 'dragonfly', 'freebsd', 'hurd', 'illumos', 'ios', 'js', 'linux', 'nacl', 'netbsd', 'openbsd', 'plan9', 'solaris', 'wasip1', 'windows', 'zos',
  '386', 'amd64', 'amd64p32', 'arm', 'armbe', 'arm64', 'arm64be', 'loong64', 'mips', 'mipsle', 'mips64', 'mips64le', 'mips64p32', 'mips64p32le',
  'ppc', 'ppc64', 'ppc64le', 'riscv', 'riscv64', 's390', 's390x', 'sparc', 'sparc64', 'wasm',
])

/**
 * The Go package (and folder) of a source module: its name in lower case, letters, digits and `_`
 * only. The plan names a module by its file stem, and by its whole path when two modules share a
 * stem (`net/util` and `io/util`, or two `__init__`): every part of such a name is kept and joined
 * (`netutil`, `ioutil`), so two modules never share one package.
 *
 * A name Go would not build is never returned: leading underscores come off (the go command
 * ignores a folder or file that starts with `_`, so `__init__` and `_helpers` would pass the build
 * without being compiled), a keyword or a special name (`type`, `map`, `main`, `init`, `testdata`,
 * `vendor`) gets the ending `pkg`, and a name never starts with a digit.
 */
export function goPackage(module: string): string {
  const parts = module.replace(/\\/gu, '/').split('/').filter(p => p.length > 0 && p !== '.' && p !== '..')
  const name = parts.map(p => p.replace(/[^A-Za-z0-9_]/gu, '')).join('').toLowerCase().replace(/^_+/u, '')
  if (name.length === 0) return 'campaign'
  if (/^\d/u.test(name)) return `p${name}`
  return GO_KEYWORDS.has(name) || GO_SPECIAL.has(name) ? `${name}pkg` : name
}
/**
 * The file stem of a package (the file is `<package>/<stem>.go`): the package name, with `_go`
 * added when the name ends in `_test` or in an operating system or architecture word
 * (`parser_test.go` is a test file and `io_windows.go` is built on Windows only, so the build
 * would pass without compiling them).
 */
export function goFile(pkgName: string): string {
  const last = pkgName.slice(pkgName.lastIndexOf('_') + 1)
  return pkgName.includes('_') && GO_FILE_SUFFIXES.has(last) ? `${pkgName}_go` : pkgName
}
const pkg = goPackage
const goPath = (module: string): string => `${pkg(module)}/${goFile(pkg(module))}.go`
const exported = (name: string): string => name.split('_').filter(Boolean).map(p => p[0]!.toUpperCase() + p.slice(1)).join('') || 'Fn'

/** The Go language version of a scaffolded module: the oldest release the toolchain hint asks for. */
export const GO_VERSION = '1.22'

/**
 * Module paths the go command refuses or that name a part of the Go distribution: `go` and
 * `toolchain` are reserved (a go.mod with `module go` fails every command), `std` and `cmd` are
 * the standard library and the tool tree.
 */
const RESERVED_MODULES: ReadonlySet<string> = new Set(['go', 'toolchain', 'std', 'cmd'])

/** A folder or workspace name as a module path: lower case; letters, digits, `.`, `-`, `_`; a letter or digit at each end. */
const modulePath = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9._-]/gu, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '')
const usable = (name: string): boolean => name.length > 0 && !RESERVED_MODULES.has(name)

/**
 * The `go.mod` a fresh target needs before its first build (R3-8), when the target root has none:
 * the language version `GO_VERSION`, no requirements, and a module path taken from, in order, the
 * target folder name, the workspace folder name (`ScaffoldInput.name`), then `translated`; the
 * first one that is not empty and not reserved wins. So the default target root `go` gives the
 * workspace name, or `translated` when the host passes none. Path relative to the target root.
 */
export function pyGoScaffold(input: ScaffoldInput): ScaffoldFile[] {
  const prefix = rootPrefix(input.targetRoot)
  if (input.existing.some(f => posixPath(f) === `${prefix}go.mod`)) return []
  // projectName gives the target folder name, or the workspace name when the target root is the workspace itself
  const name = [modulePath(projectName(input, '')), modulePath(input.name ?? '')].find(usable) ?? 'translated'
  return [{
    path: 'go.mod',
    text: `module ${name}\n\ngo ${GO_VERSION}\n`,
    why: 'Go builds a module from its go.mod and the target has none, so a minimal one is added before the first build: the module name and the Go version, no requirements.',
  }]
}

export const pyToGo: PairAdapter = {
  id: 'py->go',
  label: { from: 'Python', to: 'Go' },
  sourceLangs: ['python'],
  targetLang: 'go',
  sourceExts: ['.py'],
  targetExts: ['.go'],
  detectNames: { source: ['python', 'py'], target: ['go', 'golang'] },
  tools: TOOLS,
  ecosystem: 'go',
  registries: REGISTRIES.go,
  harness: 'golden',
  bridge: 'Subprocess shim',
  lintTool: 'go vet',
  mappingDefaults: MAPPING,
  targetPath: module => goPath(module),
  probe: found => toolchainReport(TOOLS, found),
  cacheEnv: workspace => cacheEnvFor(workspace, ['go']),
  install: () => null,
  build: ctx => goCmd(ctx, ['build', './...'], 'check'),
  test: ctx => goCmd(ctx, ['test', './...'], 'test'),
  lint: ctx => goCmd(ctx, ['vet', './...'], 'lint'),
  parseBuild: out => parseGo(out),
  parseTests: out => parseTestCounts(out),
  parseLint: out => { const diagnostics = out.code === 0 ? [] : parseGo(out).map(d => ({ ...d, level: 'warning' as const })); return { warnings: diagnostics.length, diagnostics } },
  scaffold: input => pyGoScaffold(input),
  harnessRecipe: input => pyGoHarnessRecipe(input),
  skeleton: (m: SkeletonModule): FileEdit[] => {
    const name = pkg(m.module)
    const lines = [
      `// Package ${name} is translated from the Python module ${m.module} unit by unit.`,
      `package ${name}`,
      '',
      ...m.functions.map(f => `// ${exported(f.name)}: ${f.signature.replace(/\s+/gu, ' ')}`),
      '',
    ]
    return [{ path: goPath(m.module), text: lines.join('\n') }]
  },
  compare: (expected, got, tolerance) => compareGolden(expected, got, tolerance ?? 0),
  unsafeIn: text => { const blocks = (text.match(/\bunsafe\./gu) ?? []).length; return { blocks, justified: (text.match(/\/\/\s*SAFETY:/giu) ?? []).length > 0 ? blocks : 0 } },
  // the empty interfaces are counted by the mapping rule "dynamic" (its description names the budget):
  // a model told only about the unsafe package cannot find what a failed static check counted
  unsafeRule: 'Every use of the unsafe package (unsafe.Pointer and the like) counts as one unsafe block, and so does every empty interface (interface{} or any used as a type). The uses of the unsafe package are justified when the file has a comment that starts with // SAFETY: and says why the use is sound; an empty interface is justified by a // comment on the same line that says why a concrete type cannot be used.',
}
