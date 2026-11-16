/**
 * THE golden harness contract (B.6, S1-2, R2-2, R2-11): what the test author writes, how the ENGINE
 * runs it and how the engine itself turns the run into `golden.matched` / `golden.total`. This is
 * the only definition of the contract: the host engine (`host/campaign/engine.ts`) imports these
 * helpers and the capture prompt quotes `harnessPromptLines`; `host/campaign/integrity.ts` keeps
 * hashing, static figures and the integrity record only. No model reports a figure that enters the
 * evidence; the verifier role is for diagnosis only.
 *
 * Layout per unit (`<unit>` is the host's collision-free folder name of the unit, `unitDirOf`):
 * - `<campaign>/golden/<unit>/cases.jsonl`: one `{"input": <json>, "expected": <json>}` per line,
 *   written by the test author (`expected` is what the SOURCE returns for `input`). A line may
 *   leave `expected` out (R4-4): `parseCases` reports those lines (`unfilled`), and an engine that
 *   fills them runs the source harness itself, takes its output (`fillExpected`) and writes the
 *   file back (`casesText`) before it hashes or checks anything; a case that was never filled is
 *   never a match;
 * - `<campaign>/harness/<unit>/source.<ext>`: runs the source on each input;
 * - `<campaign>/harness/<unit>/target.<ext>`: runs the TRANSLATED target on each input, never the source.
 * `<ext>` is `.py` (Python) or `.js`, `.mjs`, `.cjs` (Node); exactly one file per entry. The
 * harness folder holds source text only: a compiled module in it (`.pyc`, `.so`, `.node`, `.wasm`,
 * ...) is refused, since the engine cannot read what it would run. At most `MAX_CASES` (5,000) cases
 * per unit; more fails the capture.
 *
 * Build output (R4-4): a harness that compiles something writes every built file under the folder
 * named by the environment variable `CORTEX_HARNESS_OUT` (`HARNESS_OUT_ENV`; the engine sets it for
 * each run to `harnessOutRel(unit)` in the workspace cache), or, without the
 * variable, under a folder named `target` inside the harness folder. Folders named `target`,
 * `node_modules` and `__pycache__` (`HARNESS_OUTPUT_DIRS`) are the only places inside the harness
 * folder that are neither hashed nor read. The prompt states the rule and quotes a worked recipe
 * for a compiled pair (`harness-recipes.ts`, `PairAdapter.harnessRecipe`).
 *
 * Data files (R4-11 b): the rule against naming the golden folder is about code. A file of the
 * harness folder whose every line is a JSON value (the scratch `inputs.jsonl` the test author uses
 * to try the source harness) is data and is never refused for what its values say.
 *
 * Entry protocol (both entries): `<interpreter> <entry> <inputs.jsonl>` (`harnessArgv`; Python runs
 * with `-B`), working directory the workspace root, no network. The inputs file holds one JSON
 * input per line and nothing else: the engine writes it from `cases.jsonl` into the workspace cache
 * (`inputsRel`) before every run, so NEITHER harness ever sees the expected values. Each input is
 * written byte for byte as the test author wrote it in `cases.jsonl` (`GoldenCase.inputText`), so
 * integers beyond 2^53 (`18446744073709551615`) and float typing (`1.0`, `2.50`) reach the entry
 * unchanged; `stringifyExact` writes only a case built in code. The entry prints exactly one JSON
 * value per input line, in order, on stdout and exits 0; diagnostics go to stderr. An input on which
 * the unit fails (raises, returns an error, panics) prints `{"error": true}` and nothing else (no
 * message text, which differs between languages), and that is the case's `expected` value.
 * Numbers keep the sign of zero (`-0.0`); `NaN`, `Infinity` and `-Infinity` are read as numbers
 * (Python's `json.dumps` writes them so); an integer literal outside the safe range is read as a
 * BigInt and compared exactly (`parseJsonValue`), so an off-by-one in 64-bit arithmetic is a
 * mismatch. Input lines may hold `-0.0` and the bare `NaN`, `Infinity` and `-Infinity`; Python's
 * `json.loads` reads them, a Node entry's plain `JSON.parse` throws on the bare words and rounds big
 * integers (the prompt says so).
 *
 * The engine:
 * - refuses an entry (source or target) whose text names the cases file or the golden folder
 *   (`entryProblems`): an entry that reads the expected values could echo them;
 * - at the end of capture: parses `cases.jsonl` (`parseCases`; no case fails the capture), runs
 *   `source.*` on the inputs and compares its output with every `expected` (`compareCases`): the
 *   goldens must be what the source does now, not what the test author claims; then runs `target.*`
 *   once on the untranslated target and fails the capture when it already matches every case
 *   (the null check: such a target harness does not run the target);
 * - at equivalence: runs `target.*` and compares; `matched`, `total` and the first mismatch go into
 *   the evidence as computed here. A missing or unreadable line, an extra line, a non-zero exit, a
 *   timeout or no case at all is never a pass (0 of 0 fails).
 */

import { join } from 'node:path'
import { clip as clipText } from '../snapshot/text.js'
import type { CommandOutput, CommandSpec, CompareResult, PairAdapter } from './adapters/types.js'
import { HARNESS_OUT_ENV, HARNESS_OUTPUT_DIRS, cppRustHarnessRecipe, pyGoHarnessRecipe } from './harness-recipes.js'
import { cacheDir } from './store.js'
import type { BehaviourPolicy } from './types.js'

export { HARNESS_OUT_ENV, HARNESS_OUTPUT_DIRS, cppRustHarnessExample, cppRustHarnessRecipe, pyGoHarnessRecipe } from './harness-recipes.js'
export type { CppRustExample, HarnessRecipeInput } from './harness-recipes.js'

export const CASES_FILE = 'cases.jsonl'
export type HarnessRole = 'source' | 'target'

/** Entry extensions in lookup order, and their fixed interpreters (no other program runs a harness). */
export const HARNESS_EXTS = ['.py', '.js', '.mjs', '.cjs'] as const
export const HARNESS_INTERPRETERS: Readonly<Record<string, 'node' | 'python'>> = { '.py': 'python', '.js': 'node', '.mjs': 'node', '.cjs': 'node' }

/** At most this many cases per unit are read; more is a capture problem, not a silent cut. */
export const MAX_CASES = 5_000

/** A compiled module in a harness folder (refused: a harness is source text the engine can read). */
export const COMPILED_HARNESS_FILE = /\.(?:so|pyd|pyc|pyo|node|dll|dylib|wasm|exe|jar|class)$/iu

/**
 * One golden case. `inputText` is the raw JSON text of `input` as written in `cases.jsonl` (set by
 * `parseCases`); the inputs file carries it verbatim, so no JavaScript round trip changes a value.
 */
export interface GoldenCase {
  input: unknown
  expected: unknown
  inputText?: string
  /** The raw JSON text of `expected` as written in the file, or as the source harness printed it (`fillExpected`). */
  expectedText?: string
  /** True while the line has no `expected` yet: the engine fills it from its own source run; never a match until then. */
  unfilled?: true
}

/** The text of a case input in the inputs file and in a mismatch: as written, else exact JSON. */
export const caseInputText = (c: GoldenCase): string => c.inputText ?? stringifyExact(c.input)
/** One differing case, as the evidence and the Now card show it. */
export interface CaseMismatch { input: string; expected: string; got: string }

export interface HarnessLayout {
  golden: string                          // `<campaign>/golden/<unit>/`, workspace-relative
  harness: string                         // `<campaign>/harness/<unit>/`
  cases: string                           // `<campaign>/golden/<unit>/cases.jsonl`
}

/** The unit's folders and cases file; `relDir` is the campaign folder, workspace-relative. */
export function harnessLayout(relDir: string, unitDir: string): HarnessLayout {
  const base = relDir.replace(/\\/gu, '/').replace(/\/+$/u, '')
  return { golden: `${base}/golden/${unitDir}/`, harness: `${base}/harness/${unitDir}/`, cases: `${base}/golden/${unitDir}/${CASES_FILE}` }
}

/** The interpreter of a harness file, by its extension; null for anything else. */
export function interpreterFor(rel: string): 'node' | 'python' | null {
  const dot = rel.lastIndexOf('.')
  return dot < 0 ? null : HARNESS_INTERPRETERS[rel.slice(dot).toLowerCase()] ?? null
}


/**
 * Read a JSON value as the harness writes it: standard JSON, plus the bare `NaN`, `Infinity` and
 * `-Infinity` that Python's `json.dumps` writes. An integer literal outside the safe range
 * (`18446744073709551615`, `9007199254740993`) is returned as a BigInt with its exact digits, so
 * 64-bit values compare exactly; every other number is a Number. Throws on anything else.
 */
export function parseJsonValue(text: string): unknown {
  try { return JSON.parse(text, exactInteger) } catch (error) {
    if (!/NaN|Infinity/u.test(text)) throw error
  }
  const marks: Record<string, number> = { NaN: Number.NaN, Infinity: Number.POSITIVE_INFINITY, '-Infinity': Number.NEGATIVE_INFINITY }
  const token = '\u0000num:'
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      out += ch
      if (ch === '\\') { out += text[i + 1] ?? ''; i++ } else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    const word = ['-Infinity', 'Infinity', 'NaN'].find(w => text.startsWith(w, i))
    if (word !== undefined) { out += JSON.stringify(`${token}${word}`); i += word.length - 1; continue }
    out += ch
  }
  return JSON.parse(out, (key: string, value: unknown, context?: JsonSourceContext) => (typeof value === 'string' && value.startsWith(token) ? marks[value.slice(token.length)] : exactInteger(key, value, context)))
}

/** The third reviver argument of `JSON.parse` (source text access, Node 22): the literal of a primitive. */
interface JsonSourceContext { source?: string }

/** Reviver: an integer literal that a Number cannot hold exactly becomes a BigInt of its digits. */
function exactInteger(_key: string, value: unknown, context?: JsonSourceContext): unknown {
  if (typeof value !== 'number' || Number.isSafeInteger(value)) return value
  const source = context?.source
  return source !== undefined && /^-?\d+$/u.test(source) ? BigInt(source) : value
}

/**
 * JSON text that keeps what JSON.stringify loses: the sign of zero (`-0.0`), NaN and the infinities,
 * and a BigInt as its digits (JSON.stringify throws on one).
 */
export function stringifyExact(value: unknown): string {
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '-0.0'
    if (Number.isNaN(value)) return 'NaN'
    if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(v => stringifyExact(v)).join(',')}]`
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${stringifyExact(v)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/**
 * `cases.jsonl` as the engine reads it (a missing file reads as `null`). Every bad line is a
 * problem and is counted in `bad`; no case at all is a problem (the capture then fails).
 */
export function parseCases(text: string | null, max = MAX_CASES): { cases: GoldenCase[]; problems: string[]; bad: number; unfilled: number[] } {
  const cases: GoldenCase[] = []
  const problems: string[] = []
  const unfilled: number[] = []
  let bad = 0
  const lines = (text ?? '').split(/\r?\n/u)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line.length === 0) continue
    let value: unknown
    try { value = parseJsonValue(line) } catch { bad++; problems.push(`line ${i + 1}: not JSON`); continue }
    if (typeof value !== 'object' || value === null || Array.isArray(value) || !('input' in value)) {
      bad++
      problems.push(`line ${i + 1}: needs an "input" field (and "expected", unless the engine fills it in)`)
      continue
    }
    const members = topLevelMembers(line)
    const inputText = members?.get('input')
    if (members === null || inputText === undefined) {
      bad++
      problems.push(`line ${i + 1}: a field appears twice`)
      continue
    }
    if (cases.length >= max) { problems.push(`more than ${max} cases`); break }
    const v = value as { input: unknown; expected?: unknown }
    const expectedText = members.get('expected')
    if (expectedText === undefined) {
      // no expected value on this line: reported by line number, filled by the engine or never a match
      unfilled.push(i + 1)
      cases.push({ input: v.input, expected: undefined, inputText, unfilled: true })
    } else cases.push({ input: v.input, expected: v.expected, inputText, expectedText })
  }
  if (cases.length === 0 && bad === 0) problems.push(`${CASES_FILE} has no cases`)
  return { cases, problems, bad, unfilled }
}

/**
 * Fill the cases that have no expected value from the SOURCE harness output of the engine's own
 * run (one JSON value per case, in order). Cases that had a value keep it (the engine still
 * compares them with the same output). A line count that differs from the case count, or an output
 * line that is not JSON for an unfilled case, fills nothing and is a problem: the capture fails.
 */
export function fillExpected(cases: readonly GoldenCase[], stdout: string): { cases: GoldenCase[]; filled: number; problems: string[] } {
  const lines = stdout.split(/\r?\n/u).map(l => l.trim()).filter(l => l.length > 0)
  if (!cases.some(c => c.unfilled === true)) return { cases: [...cases], filled: 0, problems: [] }
  if (lines.length !== cases.length) {
    return { cases: [...cases], filled: 0, problems: [`The source harness printed ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} for ${cases.length} ${cases.length === 1 ? 'input' : 'inputs'}; it must print exactly one JSON value per input`] }
  }
  const out: GoldenCase[] = []
  const problems: string[] = []
  let filled = 0
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!
    if (c.unfilled !== true) { out.push(c); continue }
    let value: unknown
    try { value = parseJsonValue(lines[i]!) } catch {
      problems.push(`The source harness output for input ${i + 1} is not JSON: ${clip(lines[i]!, 80)}`)
      out.push(c)
      continue
    }
    filled++
    out.push({ input: c.input, expected: value, ...(c.inputText !== undefined ? { inputText: c.inputText } : {}), expectedText: lines[i]! })
  }
  return problems.length > 0 ? { cases: [...cases], filled: 0, problems } : { cases: out, filled, problems }
}

/**
 * `cases.jsonl` as the engine writes it back after filling: one `{"input": ..., "expected": ...}`
 * per line, both values in their text as written or as printed (no JavaScript round trip); a case
 * still without a value is written with its input alone.
 */
export function casesText(cases: readonly GoldenCase[]): string {
  return cases.map(c => (c.unfilled === true
    ? `{"input": ${caseInputText(c)}}\n`
    : `{"input": ${caseInputText(c)}, "expected": ${c.expectedText ?? stringifyExact(c.expected)}}\n`)).join('')
}

/**
 * The raw JSON text of every top-level member of a line that already parsed as an object, by key
 * (string-aware: brackets, commas and quotes inside strings are skipped), or null when a key appears
 * twice (JSON.parse would silently keep the last one, so the case is ambiguous). A carriage return
 * outside a string is JSON whitespace and is written as a space, so a reader that splits lines on it
 * (Python universal newlines) still sees one input per line.
 */
function topLevelMembers(text: string): Map<string, string> | null {
  const members = new Map<string, string>()
  const stringEnd = (from: number): number => {
    let j = from + 1
    while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
    return j + 1
  }
  const isSpace = (ch: string | undefined): boolean => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r'
  let i = text.indexOf('{') + 1
  while (i > 0 && i < text.length) {
    while (isSpace(text[i])) i++
    const ch = text[i]
    if (ch === '}' || ch === undefined) break
    if (ch === ',') { i++; continue }
    const keyEnd = stringEnd(i)
    const key = JSON.parse(text.slice(i, keyEnd)) as string
    i = keyEnd
    while (isSpace(text[i]) || text[i] === ':') i++
    const start = i
    let depth = 0
    while (i < text.length) {
      const c = text[i]!
      if (c === '"') { i = stringEnd(i); continue }
      if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0) break
      i++
    }
    if (members.has(key)) return null
    members.set(key, text.slice(start, i).trim().replace(/\r/gu, ' '))
  }
  return members
}

/**
 * The inputs file the engine writes for a run: one JSON input per line, no expected values. Each
 * input is its text as written in `cases.jsonl` (`inputText`), byte for byte; only a case built in
 * code (no `inputText`) is written with `stringifyExact`.
 */
export function inputsText(cases: readonly GoldenCase[]): string {
  return cases.map(c => `${caseInputText(c)}\n`).join('')
}

/** The inputs file of a unit's run, workspace-relative with forward slashes (inside the workspace cache). */
export function inputsRel(unitDir: string, role: HarnessRole): string {
  return `.cortex/aidlc/cache/harness/${unitDir}/${role}.inputs.jsonl`
}

/** The build output folder of a unit's harness runs, workspace-relative with forward slashes (inside the workspace cache). */
export function harnessOutRel(unitDir: string): string {
  return `.cortex/aidlc/cache/harness/${unitDir}/build`
}

/** The same folder as an absolute path: the value of `CORTEX_HARNESS_OUT` for a run. */
export function harnessOutPath(workspace: string, unitDir: string): string {
  return join(cacheDir(workspace, 'harness'), unitDir, 'build')
}

/** Where build output belongs, for a refusal text (a compiled file beside the entries, or files that changed during a run). */
export function buildOutputHint(layout: HarnessLayout): string {
  return `Build output belongs under the folder in the environment variable ${HARNESS_OUT_ENV} (or ${layout.harness}target/ when it is not set), never beside the harness entries`
}

/** The same file as an absolute path (`join(workspace, inputsRel(...))`). */
export function inputsPath(workspace: string, unitDir: string, role: HarnessRole): string {
  return join(cacheDir(workspace, 'harness'), unitDir, `${role}.inputs.jsonl`)
}

/**
 * Why an entry may not run, or null. Neither entry may read the expected values (the cases file or
 * the golden folder): both get the inputs file as their argument, and an entry that reads the
 * goldens could echo them and pass without running the source or the target.
 */
export function entryProblems(text: string, layout: HarnessLayout, role: HarnessRole): string | null {
  // R4-11 b: the rule is about code. A file whose every line is a JSON value is data (the scratch
  // inputs file); an input that is the string "golden" or names the cases file refuses nothing.
  if (isJsonLines(text)) return null
  // path-like uses only: the cases file name, the unit's `golden/<unit>` path, or `golden` as a
  // whole path segment however the path is built (`golden/`, `"golden"`, `'../golden'`); a module
  // such as `src/golden.js` or the word in a comment is not a read of the golden folder
  const golden = layout.golden.replace(/\/+$/u, '').split('/').slice(-2).join('/')
  if (text.includes(CASES_FILE) || text.includes(golden) || GOLDEN_SEGMENT.test(text)) return `The ${role} harness reads the golden folder; it must read only the inputs file it is given`
  return null
}

/**
 * True when every non-blank line of `text` is one JSON value (as `parseJsonValue` reads it) and
 * there is at least one: a data file such as `inputs.jsonl`, not code. No interpreter does anything
 * with such a file as a program (a line that is a lone string, number, array or object literal is
 * an expression without effect), so it cannot read the golden folder. Stops at the first line that
 * is not JSON, which for code is the first line.
 */
export function isJsonLines(text: string): boolean {
  let seen = false
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim()
    if (line.length === 0) continue
    const first = line[0]!
    // cheap refusal before parsing: a JSON value starts with one of these
    if (!/["\[{\-0-9tfnNI]/u.test(first)) return false
    try { parseJsonValue(line) } catch { return false }
    seen = true
  }
  return seen
}

/** `golden` as a whole path segment: after a line start, space, separator or quote, and before a separator or quote. */
const GOLDEN_SEGMENT = /(?:^|[\s/\\'"`])golden(?=[/\\'"`])/imu

/**
 * The argv of an entry run: fixed interpreter (Python with `-B`, no bytecode in the harness
 * folder), the entry, the inputs file. `python` is how this computer starts Python
 * (`pythonCommand` of the toolchain report); it is `python` when the caller does not say.
 */
export function harnessArgv(entry: string, inputs: string, python: readonly string[] = PYTHON_COMMANDS[0]!.argv): string[] {
  const interpreter = interpreterFor(entry)
  if (interpreter === null) throw new Error('A harness entry is a .py, .js, .mjs or .cjs file.')
  return interpreter === 'python' ? [...(python.length > 0 ? python : PYTHON_COMMANDS[0]!.argv), '-B', entry, inputs] : ['node', entry, inputs]
}

/** The ways a computer starts Python 3, by the tool name the Python to Go adapter probes, in order of preference. */
const PYTHON_COMMANDS: readonly { tool: string; argv: readonly string[] }[] = [
  { tool: 'python', argv: ['python'] },
  { tool: 'python3', argv: ['python3'] },
  { tool: 'py', argv: ['py', '-3'] },
]

/**
 * How to start Python on this computer: the first of `python`, `python3` and `py -3` that the
 * toolchain check found (macOS and Linux often have only `python3`, a Windows computer with the
 * launcher only `py`). `python` when none was found, so the failure names the usual command.
 */
export function pythonCommand(report: { present: readonly { name: string }[] } | null | undefined): string[] {
  const present = new Set((report?.present ?? []).map(t => t.name))
  return [...(PYTHON_COMMANDS.find(c => present.has(c.tool)) ?? PYTHON_COMMANDS[0]!).argv]
}

/**
 * The environment every harness run gets, whoever starts it (the engine's own runs and the
 * host's `campaign_run` "harness" runs): no colour codes in the output that
 * is compared, no bytecode written into the harness folder, and UTF-8 for what Python prints, so
 * the same harness prints the same bytes in both places.
 */
export const HARNESS_BASE_ENV: Readonly<Record<string, string>> = Object.freeze({ NO_COLOR: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })

export interface HarnessVerdict {
  ok: boolean
  matched: number
  total: number
  mismatches: CaseMismatch[]
  problems: string[]
}

const clip = (s: string, n = 200): string => clipText(s, n)

/**
 * Compare a run's output with the cases, line by line (`compare` is the adapter's, with the
 * policy's tolerance). Every case counts: a missing or unreadable output line is a mismatch; extra
 * output lines, a non-zero exit, a timeout or no cases at all fail the run (0 of 0 is never a pass).
 */
export function compareRun(
  compare: (expected: unknown, got: unknown, tolerance?: number) => CompareResult,
  cases: readonly GoldenCase[],
  out: CommandOutput,
  tolerance = 0,
  keep = 5,
): HarnessVerdict {
  const lines = out.stdout.split(/\r?\n/u).map(l => l.trim()).filter(l => l.length > 0)
  const mismatches: CaseMismatch[] = []
  const problems: string[] = []
  let matched = 0
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!
    const line = lines[i]
    let result: CompareResult
    if (c.unfilled === true) result = { equal: false, path: null, expected: 'no expected value (the case was never filled in)', got: line ?? 'no output' }
    else if (line === undefined) result = { equal: false, path: null, expected: stringifyExact(c.expected), got: 'no output' }
    else {
      let got: unknown
      let readable = true
      try { got = parseJsonValue(line) } catch { readable = false }
      result = readable ? compare(c.expected, got, tolerance) : { equal: false, path: null, expected: stringifyExact(c.expected), got: `not JSON: ${line}` }
    }
    if (result.equal) { matched++; continue }
    if (mismatches.length < keep) {
      const at = result.path !== null && result.path !== '$' ? ` at ${result.path}` : ''
      mismatches.push({ input: clip(caseInputText(c)), expected: clip(`${result.expected ?? stringifyExact(c.expected)}${at}`), got: clip(result.got ?? 'nothing') })
    }
  }
  if (cases.length === 0) problems.push('No golden cases to compare')
  if (lines.length > cases.length) problems.push(`${lines.length - cases.length} more output ${lines.length - cases.length === 1 ? 'line' : 'lines'} than cases`)
  if (out.timedOut === true) problems.push('The harness timed out')
  else if (out.code !== 0) problems.push(`The harness exited with ${out.code === null ? 'no exit code' : String(out.code)}`)
  return { ok: problems.length === 0 && matched === cases.length, matched, total: cases.length, mismatches, problems }
}

/**
 * The engine's comparison of one harness stdout (the exit code and timeout are the engine's own
 * checks): `matched` of `total` and the first differing case. `matched === total` only when every
 * case matched and nothing extra was printed; an extra line or no case at all is reported as
 * `first`, so a caller that requires `matched === total && first === null` never passes 0 of 0.
 */
export function compareCases(adapter: Pick<PairAdapter, 'compare'>, cases: readonly GoldenCase[], stdout: string, tolerance: number): { matched: number; total: number; first: CaseMismatch | null } {
  const verdict = compareRun((e, g, t) => adapter.compare(e, g, t), cases, { code: 0, stdout, stderr: '' }, tolerance, 1)
  const first = verdict.mismatches[0] ?? null
  if (first !== null) return { matched: verdict.matched, total: verdict.total, first }
  if (verdict.total === 0) return { matched: 0, total: 0, first: { input: 'the golden cases', expected: 'at least one case', got: 'no case' } }
  if (verdict.problems.length > 0) {
    const lines = stdout.split(/\r?\n/u).filter(l => l.trim().length > 0).length
    return { matched: Math.min(verdict.matched, verdict.total - 1), total: verdict.total, first: { input: 'the whole inputs file', expected: `${verdict.total} output lines`, got: `${lines} output lines` } }
  }
  return { matched: verdict.matched, total: verdict.total, first: null }
}

/** Behaviour policy to comparison tolerance: `exact` compares exactly (the sign of zero counts). */
export const toleranceOf = (policy: BehaviourPolicy): number => (policy === 'exact' ? 0 : 1e-9)

/** What the caller knows beyond the layout and the targets; every field is optional. */
export interface HarnessPromptOptions {
  /**
   * The pair's worked recipe (`adapter.harnessRecipe?.(...)`); an empty list for none. Absent: read
   * from the target file type (`.rs`: C++ to Rust, `.go`: Python to Go), so a host that passes
   * nothing still gives a compiled pair its recipe.
   */
  recipe?: readonly string[]
  /** The unit's source files, the target root and the probed source compiler, for the default recipe. */
  sourceFiles?: readonly string[]
  targetRoot?: string
  compiler?: string | null
  /**
   * True when the engine fills missing `expected` values from its own source run (`fillExpected`).
   * Only then does the prompt tell the test author to leave them out: said to an engine that does
   * not fill, every such capture would fail.
   */
  fills?: boolean
}

/** The recipe of a compiled pair by its target file type, or none. */
function defaultRecipe(layout: HarnessLayout, targets: readonly string[], options: HarnessPromptOptions): string[] {
  const input = {
    harness: layout.harness.replace(/\/+$/u, ''), targets,
    ...(options.sourceFiles !== undefined ? { sourceFiles: options.sourceFiles } : {}),
    ...(options.targetRoot !== undefined ? { targetRoot: options.targetRoot } : {}),
    ...(options.compiler !== undefined ? { compiler: options.compiler } : {}),
  }
  if (targets.some(t => /\.rs$/iu.test(t))) return cppRustHarnessRecipe(input)
  if (targets.some(t => /\.go$/iu.test(t))) return pyGoHarnessRecipe(input)
  return []
}

/**
 * The contract as the capture prompt states it (one line per item): the folders the test author
 * writes, what each entry reads and prints, where build output goes, what the engine checks, and
 * for a compiled pair a worked recipe. The engine's capture prompt quotes these lines so the prompt
 * and this module never drift apart.
 */
export function harnessPromptLines(layout: HarnessLayout, targets: readonly string[], options: HarnessPromptOptions = {}): string[] {
  const golden = layout.golden.replace(/\/+$/u, '')
  const harness = layout.harness.replace(/\/+$/u, '')
  const limit = `At most ${String(MAX_CASES).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')} cases; more fails the capture.`
  const recipe = options.recipe ?? defaultRecipe(layout, targets, options)
  return [
    options.fills === true
      ? `- ${golden}/${CASES_FILE}: one JSON object per line, {"input": <the arguments>}. Leave "expected" out: the engine runs the source harness itself and writes the expected values into the file, so never copy outputs by hand. Cover ordinary values, edge values and error cases. ${limit}`
      : `- ${golden}/${CASES_FILE}: one JSON object per line, {"input": <the arguments>, "expected": <the output the SOURCE gives for them>}. Cover ordinary values, edge values and error cases. ${limit}`,
    `- ${harness}/source.py (or .js, .mjs, .cjs): runs the SOURCE unit; ${harness}/target.py (or .js, .mjs, .cjs): runs the TRANSLATED unit in ${targets.join(', ')}, never the source. Exactly one file per entry.`,
    'The harness folder holds source text only: a compiled module in it (.pyc, .so, .pyd, .node, .wasm, .dll, .exe and the like) is refused.',
    `Build output: a harness that compiles anything writes every built file (programs, object files, lock files, driver projects) under the folder named by the environment variable ${HARNESS_OUT_ENV}, or, when that variable is not set, under ${harness}/target. Inside the harness folder only folders named ${HARNESS_OUTPUT_DIRS.join(', ')} may hold build output; any other file that appears or changes in ${golden} or ${harness} during a run fails the capture. Write driver sources into the output folder at run time, never beside the entries.`,
    'Each harness takes the path of an INPUTS file as its only argument: one JSON input per line and nothing else (no expected values). It runs the unit on every input in order and prints exactly one JSON value per input on its own line, and nothing else; diagnostics go to stderr.',
    `Error cases: when the unit fails on an input (raises, returns an error, panics), both harnesses print exactly {"error": true} for it, with no message text, and ${options.fills === true ? 'the engine records it as the expected value' : 'that is its "expected" value in the cases file'}.`,
    'Each input reaches the harness exactly as written in the cases file. Input lines may hold -0.0 and the bare words NaN, Infinity and -Infinity: Python json.loads reads them; in Node, replace the bare words before JSON.parse. Print -0.0 for a negative zero.',
    'Integers beyond 2^53 (64-bit edge values such as 18446744073709551615) are compared exactly, digit for digit: in Node, read them as BigInt (a JSON.parse reviver using context.source) and print their digits, never through a Number.',
    `Neither harness may read ${CASES_FILE} or the golden folder: a harness code file whose text names them is refused. A file of JSON lines (an inputs file) is data and may hold any value.`,
    'The engine writes the inputs file, runs both harnesses itself and counts the cases: a case whose expected value is not what the source prints fails the capture, and a target harness that already matches every case before anything is translated is refused, because it does not run the target.',
    ...recipe,
  ]
}
