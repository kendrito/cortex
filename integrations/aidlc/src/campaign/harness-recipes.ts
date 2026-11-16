/**
 * Worked harness recipes for the pairs whose harness has to compile something (R4-4): where build
 * output goes, how the source entry compiles the unit's own files with the compiler the probe
 * found, and how the target entry builds a small driver against the translated project. The
 * capture prompt quotes these lines (`harnessPromptLines`, `PairAdapter.harnessRecipe`), because a
 * model that is only told "write a harness" for C++ puts a binary beside the entries, and the
 * engine then refuses the folder (a compiled file, or files that changed during the run).
 *
 * The rule every recipe follows: the harness folder holds the two entries and the inputs file the test author tries them with, nothing else. Every
 * built file (driver sources included) goes under the folder named by `CORTEX_HARNESS_OUT`, which
 * the engine sets for each harness run to a folder in the workspace cache; without the variable
 * (an older host) the entry falls back to a folder named `target` inside the harness folder, which
 * the engine never hashes. Driver sources are embedded in the entry as text and written to the
 * output folder at run time.
 *
 * `cppRustHarnessExample` produces the two entries as complete, runnable Node files; the recipe
 * shows them for a small demonstration unit, and the tests run the same generator with real
 * `g++` and `cargo`. Pure text: no imports from the rest of the engine (the adapters and
 * `harness.ts` both import this file).
 */

/** The environment variable that names the build output folder of a harness run. */
export const HARNESS_OUT_ENV = 'CORTEX_HARNESS_OUT'
/** Folder names inside a harness folder that may hold build output (never hashed, never read as harness text). */
export const HARNESS_OUTPUT_DIRS = ['target', 'node_modules', '__pycache__'] as const

export interface HarnessRecipeInput {
  /** The unit's harness folder, workspace-relative, forward slashes, no trailing slash. */
  harness: string
  /** The unit's target files, workspace-relative. */
  targets: readonly string[]
  /** The unit's source files, workspace-relative; absent: the example uses a stand-in name. */
  sourceFiles?: readonly string[]
  /** The target root, workspace-relative (`.` for the workspace); absent: read from the first target file. */
  targetRoot?: string
  /** The source compiler the toolchain probe found (`g++`, `clang++` or `cl`); absent: `g++`, and the text says to use the probed one. */
  compiler?: string | null
}

export interface CppRustExample {
  /** The C++ compiler to run: `g++`, `clang++` or `cl`. */
  compiler: string
  /** The unit's C++ files to compile with the driver, workspace-relative. */
  sourceFiles: readonly string[]
  /** Include folders for the driver, workspace-relative. */
  includeDirs: readonly string[]
  /** The Rust crate root (the folder with `Cargo.toml`), workspace-relative. */
  crateRoot: string
  /** The translated file the target entry exercises, workspace-relative (named in the entry text). */
  targetFile: string
  /** The whole C++ driver: reads one input per line from stdin, prints one JSON value per line. */
  cxxDriver: string
  /** The whole Rust driver (`main.rs`); the translated crate is in scope as `unit`. */
  rustDriver: string
}

const slash = (p: string): string => p.replace(/\\/gu, '/').replace(/\/+$/u, '')
const jsList = (items: readonly string[]): string => items.map(i => JSON.stringify(i)).join(', ')

/** The shared head of both entries: imports, the output folder and the inputs as plain token lines. */
const ENTRY_HEAD = String.raw`import { execFileSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// All build output goes here, never beside the entries.
const here = dirname(fileURLToPath(import.meta.url))
const out = process.env.CORTEX_HARNESS_OUT || join(here, 'target')
const exe = process.platform === 'win32' ? '.exe' : ''
// One input per line reaches the driver as plain tokens: [3, -4] becomes "3 -4". Text only, so
// 64-bit integers keep every digit. For strings or nested inputs, pass the JSON line through
// unchanged and parse it in the driver instead.
const lines = readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(l => l.trim() !== '')
const stdin = lines.map(l => l.split(/[^-+.0-9A-Za-z]+/).filter(Boolean).join(' ')).join('\n') + '\n'
// A harness runs confined, and a confined process cannot connect a child to itself, so no child
// is given one. The compiler prints to the error output (some compilers print file names to their
// standard output, which would land in the output that is compared), and the driver reads its
// input from a file opened here and prints to the output of this entry.
const quiet = { stdio: ['ignore', 2, 'inherit'] }
function runDriver(bin, work) {
  const tokens = join(work, 'inputs.tokens')
  writeFileSync(tokens, stdin)
  const fd = openSync(tokens, 'r')
  try {
    execFileSync(bin, [], { stdio: [fd, 'inherit', 'inherit'] })
  } finally {
    closeSync(fd)
  }
}
`

/**
 * The two entries of a C++ to Rust unit as complete Node files (`source.mjs`, `target.mjs`). Both
 * run from the workspace root (the engine's working directory for a harness), write only under the
 * output folder and print exactly what their driver prints.
 */
export function cppRustHarnessExample(spec: CppRustExample): { source: string; target: string } {
  const cl = spec.compiler === 'cl'
  const sources = spec.sourceFiles.map(slash)
  const includes = spec.includeDirs.map(slash)
  const argv = cl
    ? `['/nologo', '/EHsc', '/std:c++17', ...[${jsList(includes)}].map(d => '/I' + resolve(d)), '/Fo' + work + sep, '/Fe' + bin, driver, ...[${jsList(sources)}].map(f => resolve(f))]`
    : `['-std=c++17', '-O1', ...[${jsList(includes)}].map(d => '-I' + resolve(d)), driver, ...[${jsList(sources)}].map(f => resolve(f)), '-o', bin]`
  const source = `// Source harness: compiles the unit from ${sources.join(', ')} with ${spec.compiler} and runs it on every input.
${ENTRY_HEAD}
const DRIVER = ${JSON.stringify(spec.cxxDriver)}

const work = join(out, 'source')
mkdirSync(work, { recursive: true })
const driver = join(work, 'driver.cpp')
writeFileSync(driver, DRIVER)
const bin = join(work, 'run' + exe)
execFileSync(${JSON.stringify(spec.compiler)}, ${argv}, quiet)
runDriver(bin, work)
`
  const target = `// Target harness: builds a driver against the translated crate and runs the unit in ${slash(spec.targetFile)} on every input.
${ENTRY_HEAD}
const DRIVER = ${JSON.stringify(spec.rustDriver)}

const crate = resolve(${JSON.stringify(slash(spec.crateRoot))})
const name = /^\\s*name\\s*=\\s*"([^"]+)"/m.exec(readFileSync(join(crate, 'Cargo.toml'), 'utf8'))[1]
const work = join(out, 'target-driver')
mkdirSync(join(work, 'src'), { recursive: true })
writeFileSync(join(work, 'Cargo.toml'), [
  '[package]', 'name = "harness-driver"', 'version = "0.0.0"', 'edition = "2021"', '',
  '[dependencies]', 'unit = { package = "' + name + '", path = "' + crate.split(sep).join('/') + '" }', '',
  '[workspace]', '',
].join('\\n'))
writeFileSync(join(work, 'src', 'main.rs'), DRIVER)
const built = join(out, 'cargo')
execFileSync('cargo', ['build', '--offline', '--quiet', '--manifest-path', join(work, 'Cargo.toml'), '--target-dir', built], quiet)
const bin = join(built, 'debug', 'harness-driver' + exe)
runDriver(bin, work)
`
  return { source, target }
}

const DEMO_CXX = `#include <iostream>
#include <sstream>
#include <string>

long long clamp_add(long long a, long long b);   // or include the header of the unit

int main() {
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream in(line);
    long long a = 0, b = 0;
    in >> a >> b;
    try {
      std::cout << clamp_add(a, b) << "\\n";
    } catch (...) {
      std::cout << "{\\"error\\": true}\\n";
    }
  }
  return 0;
}
`

const DEMO_RUST = `use std::io::{self, BufRead};

fn main() {
    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let line = line.unwrap();
        let mut it = line.split_whitespace();
        let a: i64 = it.next().unwrap().parse().unwrap();
        let b: i64 = it.next().unwrap().parse().unwrap();
        match std::panic::catch_unwind(|| unit::MODULE::clamp_add(a, b)) {
            Ok(v) => println!("{}", v),
            Err(_) => println!("{{\\"error\\": true}}"),
        }
    }
}
`

/** The folder of a Rust target file's crate: the part before `/src/`, else the given root, else `.`. */
function crateRootOf(target: string | undefined, root: string | undefined): string {
  if (root !== undefined && root !== '') return slash(root) === '' ? '.' : slash(root)
  const at = target === undefined ? -1 : slash(target).lastIndexOf('/src/')
  return target === undefined || at < 0 ? '.' : slash(target).slice(0, at)
}

const SOURCE_COMPILERS: readonly string[] = ['g++', 'clang++', 'cl']

/**
 * C and C++ to Rust: the build-output rule in this pair's words and a worked pair of entries for a
 * demonstration function, with this unit's file names filled in where they are known.
 */
export function cppRustHarnessRecipe(input: HarnessRecipeInput): string[] {
  const harness = slash(input.harness)
  const target = input.targets[0] === undefined ? 'rust/src/unit.rs' : slash(input.targets[0])
  const crateRoot = crateRootOf(input.targets[0], input.targetRoot)
  const sources = input.sourceFiles !== undefined && input.sourceFiles.length > 0 ? input.sourceFiles.map(slash) : ['cpp/unit.cpp']
  const compilable = sources.filter(f => !/\.(?:h|hh|hpp|hxx|inl)$/iu.test(f))
  const known = input.compiler !== undefined && input.compiler !== null && SOURCE_COMPILERS.includes(input.compiler)
  const compiler = known ? input.compiler! : 'g++'
  const module = (target.split('/').pop() ?? 'unit').replace(/\.rs$/u, '')
  const dirs = [...new Set(sources.map(f => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.')))]
  const example = cppRustHarnessExample({
    compiler, sourceFiles: compilable.length > 0 ? compilable : sources, includeDirs: dirs, crateRoot, targetFile: target,
    cxxDriver: DEMO_CXX, rustDriver: DEMO_RUST.replace('MODULE', module),
  })
  return [
    `Recipe for a compiled pair (C or C++ to Rust). Both entries are Node files (${harness}/source.mjs and ${harness}/target.mjs): Node is always present, and it starts the compiler and the built program for you.`,
    `- source.mjs compiles the unit from its own source files with ${known ? `${compiler}, the compiler the toolchain probe found` : `the C++ compiler the toolchain report lists (the example uses g++; use clang++ or cl when that is the one installed)`}, together with a small driver that reads the inputs and prints one JSON value per line.`,
    `- target.mjs builds a small driver crate that depends on the translated crate in ${crateRoot} by path (in scope as "unit") and calls the translated function; it builds with cargo build --offline. The function must be public and reachable as unit::<module>::<function>. Before the unit is translated this build fails, and that is expected: the engine counts it as "does not match yet".`,
    `- Every built file goes under the folder in the environment variable ${HARNESS_OUT_ENV} (when it is not set: ${harness}/target). The driver sources are text inside the entry and are written there at run time, so the harness folder holds the two entries and your inputs file, nothing else. Never write a binary, an object file, a Cargo.lock or a driver project beside the entries.`,
    `- A harness must never give a child process a pipe: the harness runs confined, and there the default stdio of execFileSync or spawnSync (and the "input" option, and Python subprocess with PIPE or capture_output) fails with EPERM. Start the compiler with stdio ["ignore", 2, "inherit"], so its messages go to the error output and only the driver prints to the output that is compared. Give the driver its input as a file: write the input lines to a file under the ${HARNESS_OUT_ENV} folder, open it with openSync and pass that file descriptor as stdin, with stdout and stderr inherited, so the driver prints straight to the output of the entry.`,
    '- The drivers print numbers as plain JSON numbers (for a float print enough digits, and the words NaN, Infinity and -Infinity), and exactly {"error": true} when the unit throws, aborts with an error result or panics.',
    'Worked example for a function clamp_add(a, b) on two 64-bit integers. Keep the structure; change the file names, the driver code and how the arguments are read so they fit this unit:',
    `----- ${harness}/source.mjs -----`,
    example.source.trimEnd(),
    `----- ${harness}/target.mjs -----`,
    example.target.trimEnd(),
    '----- end of the example -----',
  ]
}

/**
 * Python to Go: the source runs as it is; the target entry builds a driver module against the
 * translated module. Text only: Go was not installed where this was written, so the recipe is
 * checked against the Go rules, not by a run.
 */
export function pyGoHarnessRecipe(input: HarnessRecipeInput): string[] {
  const harness = slash(input.harness)
  const root = input.targetRoot !== undefined && input.targetRoot !== '' ? slash(input.targetRoot) || '.' : (input.targets[0]?.split(/[\\/]/u)[0] ?? 'go')
  return [
    `Recipe for a compiled target (Python to Go). ${harness}/source.py imports the unit from its own Python file and calls it for each input: nothing is built (the engine runs Python without writing bytecode).`,
    `- The target entry (${harness}/target.py or target.mjs) builds a small Go driver and runs it. It writes a driver module into a folder under the folder in the environment variable ${HARNESS_OUT_ENV} (when it is not set: ${harness}/target): a go.mod with "module harnessdriver", a "go 1.22" line, a "require <module> v0.0.0" line and a "replace <module> => <absolute path of ${root}>" line, where <module> is the module line of ${root}/go.mod; and a main.go that imports the translated package, reads one input per line from stdin and prints one JSON value per line.`,
    `- Build it in that folder with: go build -o <output folder>/run . with the environment GOFLAGS=-mod=mod, GOPROXY=off, GOSUMDB=off and GOCACHE=<output folder>/gocache, then run the built program and let it print straight to the output of the entry. Before the unit is translated this build fails, and that is expected.`,
    `- The target entry must never give a child process a pipe: the harness runs confined, and there a pipe to a child fails with EPERM (in Python: subprocess with PIPE, capture_output or input; in Node: the default stdio of execFileSync or spawnSync, or the "input" option). Start the compiler (go build) with stdio ["ignore", 2, "inherit"] (in Python: stdin=subprocess.DEVNULL, stdout=sys.stderr), so its messages go to the error output and only the driver prints to the output that is compared. For the driver, write the input lines to a file under the ${HARNESS_OUT_ENV} folder, open that file and pass it as stdin (Python: subprocess.run([...], stdin=open(path), check=True); Node: openSync and stdio [fd, 'inherit', 'inherit']), with stdout and stderr inherited.`,
    `- The harness folder holds the two entries and your inputs file, nothing else: never write the driver module, a go.sum or a built program beside them.`,
    '- The driver prints exactly {"error": true} when the translated function returns an error or panics (recover in a deferred function).',
  ]
}
