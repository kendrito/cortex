/**
 * What keeps a campaign's evidence honest (MASTER-PLAN B.5, B.6, F.3 item 5), as pure helpers the
 * engine calls:
 *
 * - The golden harness contract is A07's `campaign/harness.ts` alone (R3-2): its `parseCases`,
 *   `compareCases`, `inputsText` and prompt lines are the ones the engine uses; nothing of it is
 *   repeated here. The test author writes
 *   `golden/<unit>/cases.jsonl` (one `{"input": ..., "expected": ...}` per line) and two harness
 *   entry points under `harness/<unit>/`: `source.*` runs the SOURCE on every input and `target.*`
 *   runs the TARGET. The engine writes the inputs alone (no expected values) to the workspace cache
 *   and passes that file as each entry's only argument; an entry prints one JSON value per input,
 *   in order. A harness file that names the cases file or the golden folder is refused
 *   (`harnessProblem`, A07 `entryProblems`), and so is a compiled module beside it. The engine runs
 *   both entries itself (no model in the loop), counts the cases, compares each output with the
 *   adapter's `compare` and computes matched and total; at the first capture the target entry also
 *   runs once against the untranslated target and must not match (it has to run the target).
 * - Hashes. The golden and harness folders of a unit are hashed at capture (every file, build output
 *   folders aside) and checked before and after every equivalence run; the carried test files, the
 *   test runner configuration (`runnerConfigFiles`) and the test definitions inside an in-place
 *   unit's own files are recorded at the design approval and checked at equivalence and
 *   integration; the carried suite's passed count on the untranslated code is the baseline every
 *   later run must reach; a verified unit's target files are hashed at verification and re-checked
 *   after a later edit of a shared file and before done.
 * - Static figures. Unsafe blocks (the adapter's scanner) and the mapping rules' grep checks,
 *   counted in the unit's target files before its first translation and after each build, so a
 *   unit is judged on what it added against the design's unsafe budget.
 */

import type { Definition, FsLike, PairAdapter } from '../../campaign/index.js'
import { COMPILED_HARNESS_FILE, buildOutputHint, entryProblems, harnessLayout, sha256 } from '../../campaign/index.js'
import { clip } from '../internal.js'

/** Files hashed per golden or harness folder. */
export const MAX_HASHED_FILES = 2_000

/** Build output folders a harness may create itself (rebuilt on every run, so never hashed). */
export const OUTPUT_DIRS: ReadonlySet<string> = new Set(['__pycache__', 'node_modules', 'target'])

/**
 * sha256 over a folder: its files' paths (relative, sorted) and contents, nested folders included.
 * A missing folder hashes as empty. Works on the store's file system port (a folder is a name
 * whose `readdir` lists children; a file is a name `readFile` reads).
 */
export async function hashTree(fs: FsLike, dir: string, keep: (rel: string) => boolean = () => true): Promise<string> {
  const entries: string[] = []
  const walk = async (folder: string, rel: string): Promise<void> => {
    let names: string[]
    try { names = await fs.readdir(folder) } catch { return }
    for (const name of [...names].sort()) {
      if (entries.length >= MAX_HASHED_FILES) return
      if (OUTPUT_DIRS.has(name) || /\.tmp-\d+-\d+$/u.test(name)) continue
      const path = `${folder}/${name}`
      const childRel = rel === '' ? name : `${rel}/${name}`
      const children = await fs.readdir(path).catch(() => null)
      if (children !== null && children.length > 0) { await walk(path, childRel); continue }
      if (!keep(childRel)) continue
      const text = await fs.readFile(path).catch(() => null)
      if (text !== null) entries.push(`${childRel}\u0000${sha256(text)}`)
    }
  }
  await walk(dir.replace(/[\\/]+$/u, ''), '')
  return sha256(entries.sort().join('\n'))
}

/** sha256 of a file's text, or of the marker `missing`. */
export const textHash = (text: string | null): string => sha256(text ?? '\u0000missing')

/**
 * A test definition: one in a test file (the index's `test` flag) or a test inside a unit's own
 * file (Rust `mod tests` and `#[test]` functions named `test_*`, Python `test_*`, Go `Test*`).
 */
export function isTestDefinition(d: Pick<Definition, 'test' | 'name' | 'qualified' | 'container'>): boolean {
  if (d.test) return true
  if (/^test_?|^Test[A-Z_]/u.test(d.name)) return true
  return d.container === 'tests' || /(^|::)tests(::|$)/u.test(d.qualified)
}

// ---- static figures (unsafe budget, mapping rules) ----------------------------------------------------

export interface StaticFigures { blocks: number; justified: number; rules: Record<string, number> }

const BUDGETED = /budget/iu
const COMMENT = /(\/\/|#)\s*\S/u

/**
 * R3-9: a target text with its comments blanked, line for line: block comments become spaces (their
 * line breaks stay) and the `//` tail of each line is removed (a `//` right after a colon, as in a
 * URL, is left). Grep rules are counted on this text, so a comment that only mentions `panic!(`,
 * `.unwrap()` or the word `any` is no hit.
 */
export function codeOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, block => block.replace(/[^\n\r]/gu, ' '))
    .replace(/(^|[^:])\/\/[^\n\r]*/gmu, '$1')
}

/**
 * Unsafe blocks and mapping-rule hits in a target text. A grep rule whose description names the
 * unsafe budget ("no `any` beyond the budget") counts toward the unsafe blocks, unless the
 * adapter's unsafe scanner already counts that line; a comment on the line justifies it. Any other
 * grep rule is counted per rule. Rules are counted on the code alone (`codeOf`, R3-9) unless the
 * rule looks for something that lives in comments (`check.inComments`, `@ts-ignore`); whether a
 * budgeted hit is justified is still read from the whole line (`x as any // reason`).
 */
export function staticFigures(adapter: Pick<PairAdapter, 'unsafeIn' | 'mappingDefaults'>, text: string): StaticFigures {
  const scanned = adapter.unsafeIn(text)
  let blocks = scanned.blocks
  let justified = scanned.justified
  const rules: Record<string, number> = {}
  const lines = text.split('\n')
  const code = codeOf(text)
  const codeLines = code.split('\n')
  for (const rule of adapter.mappingDefaults) {
    if (rule.check.kind !== 'grep' || rule.check.pattern === null) continue
    let re: RegExp
    try { re = new RegExp(rule.check.pattern, 'gu') } catch { continue }
    const whole = rule.check.inComments === true
    if (BUDGETED.test(rule.check.description)) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        const hits = ((whole ? line : codeLines[i] ?? '').match(re) ?? []).length
        if (hits === 0 || adapter.unsafeIn(line).blocks > 0) continue
        blocks += hits
        if (COMMENT.test(line)) justified += hits
      }
    } else {
      rules[rule.id] = ((whole ? text : code).match(re) ?? []).length
    }
  }
  return { blocks, justified: Math.min(justified, blocks), rules }
}

/**
 * What one unit added between its baseline and now, judged against the unsafe budget: the unit's
 * own unsafe blocks and how many carry a justification, and the first problem (over the budget, an
 * unjustified block, a new hit of a mapping rule), or null.
 */
export function staticVerdict(adapter: Pick<PairAdapter, 'mappingDefaults'>, before: StaticFigures, after: StaticFigures, budget: number): { unsafe: { blocks: number; justified: number }; problem: string | null } {
  const blocks = Math.max(0, after.blocks - before.blocks)
  const justified = Math.min(blocks, Math.max(0, after.justified - before.justified))
  const problems: string[] = []
  if (blocks > budget) problems.push(`${blocks} unsafe ${blocks === 1 ? 'block' : 'blocks'} added, over the budget of ${budget}`)
  else if (blocks > justified) problems.push(`${blocks - justified} unsafe ${blocks - justified === 1 ? 'block has' : 'blocks have'} no justification comment`)
  for (const rule of adapter.mappingDefaults) {
    const added = (after.rules[rule.id] ?? 0) - (before.rules[rule.id] ?? 0)
    if (added > 0) problems.push(`mapping rule "${rule.id}" (${rule.check.description}): ${added} new`)
  }
  return { unsafe: { blocks, justified }, problem: problems.length === 0 ? null : clip(problems.join('; '), 400) }
}

// ---- the integrity record (integrity.json) ---------------------------------------------------------

export interface Integrity {
  v: 1
  /** unit -> hash of its golden and harness folders, taken at capture. */
  golden: Record<string, string>
  /** Carried test file -> sha256, taken at the design approval (null until then). */
  tests: Record<string, string> | null
  /**
   * `tests` is not every file under the test folders: the list stopped at the cap or the workspace
   * listing was cut short when it was taken. A file under a test folder that is not in `tests` is
   * then not known to be new, so the added-file check is skipped (changes to recorded files are
   * still seen). Part of the oracle digest when true.
   */
  partial?: boolean
  /** In-place unit file -> the texts of the test definitions inside it, taken at the design approval. */
  inline: Record<string, string[]> | null
  /** unit -> target file -> sha256 at verification (or at the last check that passed). */
  targets: Record<string, Record<string, string>>
  /** unit -> static figures of its target files before its first translation. */
  baseline: Record<string, StaticFigures>
  /**
   * unit -> the source it was last planned or re-captured against, after it went stale once: its
   * files' hashes and its definitions' hashes (`kind:qualified`). Until then the index's own.
   */
  seen: Record<string, SourceSeen>
  /** Target file -> sha256 of the skeleton stub the engine wrote there (a target still equal to it was never translated). */
  skeleton: Record<string, string>
  /** Test runner configuration file -> hash (`runnerConfigHash`), taken at the design approval (null until then). */
  config: Record<string, string> | null
  /** The carried suite on the untranslated code, measured once before the first unit: every later run must reach `passed`. */
  suite: { passed: number; failed: number; at: string } | null
  /** In-place unit -> its files' hashes before its first translation (a translator that changed nothing is seen, R3-12 e). */
  original: Record<string, Record<string, string>>
  /**
   * N4: js->ts unit -> the target files that did not exist before its first translation, written once
   * together with the unit's baseline. Only those are removed again when the unit parks unproven; a
   * file the person had is never listed. On disk, so a restart mid-unit still knows them.
   */
  created?: Record<string, string[]>
}

/** The source a unit was last captured against (B.5 staleness). */
export interface SourceSeen { files: Record<string, string>; defs: Record<string, string> }

export const emptyIntegrity = (): Integrity => ({ v: 1, golden: {}, tests: null, inline: null, targets: {}, baseline: {}, seen: {}, skeleton: {}, config: null, suite: null, original: {}, created: {} })

const strings = (value: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (typeof v === 'string') out[k] = v
  return out
}

const figures = (value: unknown): StaticFigures | null => {
  if (typeof value !== 'object' || value === null) return null
  const v = value as { blocks?: unknown; justified?: unknown; rules?: unknown }
  if (typeof v.blocks !== 'number' || typeof v.justified !== 'number') return null
  const rules: Record<string, number> = {}
  if (typeof v.rules === 'object' && v.rules !== null) for (const [k, n] of Object.entries(v.rules as Record<string, unknown>)) if (typeof n === 'number') rules[k] = n
  return { blocks: v.blocks, justified: v.justified, rules }
}

/** Read a stored integrity record defensively (a corrupt file is an empty record). */
export function readIntegrity(raw: unknown): Integrity {
  const out = emptyIntegrity()
  if (typeof raw !== 'object' || raw === null) return out
  const r = raw as Record<string, unknown>
  out.golden = strings(r.golden)
  out.tests = r.tests === null || r.tests === undefined ? null : strings(r.tests)
  if (r.partial === true) out.partial = true
  if (typeof r.inline === 'object' && r.inline !== null) {
    const inline: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(r.inline as Record<string, unknown>)) if (Array.isArray(v)) inline[k] = v.filter((s): s is string => typeof s === 'string')
    out.inline = inline
  }
  if (typeof r.targets === 'object' && r.targets !== null) for (const [k, v] of Object.entries(r.targets as Record<string, unknown>)) out.targets[k] = strings(v)
  if (typeof r.baseline === 'object' && r.baseline !== null) {
    for (const [k, v] of Object.entries(r.baseline as Record<string, unknown>)) { const f = figures(v); if (f !== null) out.baseline[k] = f }
  }
  if (typeof r.seen === 'object' && r.seen !== null) {
    for (const [k, v] of Object.entries(r.seen as Record<string, unknown>)) {
      if (typeof v !== 'object' || v === null) continue
      const s = v as { files?: unknown; defs?: unknown }
      out.seen[k] = { files: strings(s.files), defs: strings(s.defs) }
    }
  }
  out.skeleton = strings(r.skeleton)
  out.config = r.config === null || r.config === undefined ? null : strings(r.config)
  if (typeof r.suite === 'object' && r.suite !== null) {
    const v = r.suite as { passed?: unknown; failed?: unknown; at?: unknown }
    if (typeof v.passed === 'number' && typeof v.failed === 'number' && typeof v.at === 'string') out.suite = { passed: v.passed, failed: v.failed, at: v.at }
  }
  if (typeof r.original === 'object' && r.original !== null) for (const [k, v] of Object.entries(r.original as Record<string, unknown>)) out.original[k] = strings(v)
  const created: Record<string, string[]> = {}
  if (typeof r.created === 'object' && r.created !== null && !Array.isArray(r.created)) {
    for (const [k, v] of Object.entries(r.created as Record<string, unknown>)) if (Array.isArray(v)) created[k] = v.filter((s): s is string => typeof s === 'string')
  }
  out.created = created
  return out
}

// ---- the harness folder (R2-2, R2-6 of pass 5) ------------------------------------------------------

/** Compiled modules and bytecode a harness could load without its text being checked or hashed (A07's pattern). */
export const COMPILED_MODULE = COMPILED_HARNESS_FILE

/** The files under a folder (relative, forward slashes), build output folders aside; at most MAX_HASHED_FILES. */
export async function filesUnder(fs: FsLike, dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (folder: string, rel: string): Promise<void> => {
    let names: string[]
    try { names = await fs.readdir(folder) } catch { return }
    for (const name of [...names].sort()) {
      if (out.length >= MAX_HASHED_FILES) return
      if (OUTPUT_DIRS.has(name) || /\.tmp-\d+-\d+$/u.test(name)) continue
      const path = `${folder}/${name}`
      const childRel = rel === '' ? name : `${rel}/${name}`
      const children = await fs.readdir(path).catch(() => null)
      if (children !== null && children.length > 0) { await walk(path, childRel); continue }
      out.push(childRel)
    }
  }
  await walk(dir.replace(/[\\/]+$/u, ''), '')
  return out
}

/**
 * Why a unit's harness folder may not run, or null: a compiled module beside the entries (it is
 * neither read nor hashed as text), or a harness file that names the cases file or the golden
 * folder (the expected values must never reach a harness; A07 `entryProblems`, applied to every
 * file of the folder and to both entries). `texts` maps each file (relative to the folder) to its text.
 */
export function harnessProblem(relDir: string, unitDir: string, texts: ReadonlyMap<string, string | null>): string | null {
  const layout = harnessLayout(relDir, unitDir)
  for (const [rel, text] of texts) {
    // Pass 5 R4-4: the refusal names where build output belongs.
    if (COMPILED_MODULE.test(rel)) return `The harness folder holds a compiled module (${rel}); a harness is source text only. ${buildOutputHint(layout)}`
    if (text !== null && entryProblems(text, layout, 'target') !== null) return `The harness file ${rel} names the golden cases; a harness reads only the inputs file it is given`
  }
  return null
}

/**
 * Does a harness text name one of these files (R3-6)? By its workspace-relative path, its file name,
 * or its name without the extension as a whole word (an import of the module). A source harness must
 * name a source file of its unit and a target harness a target file: a harness that names neither
 * runs something else (its own copy of the logic).
 */
export function namesFile(text: string, files: readonly string[]): boolean {
  const lower = text.replace(/\\/gu, '/').toLowerCase()
  for (const file of files) {
    const path = file.replace(/\\/gu, '/').replace(/^\.\//u, '').toLowerCase()
    const base = path.split('/').pop() ?? path
    if (path !== '' && lower.includes(path)) return true
    if (base !== '' && lower.includes(base)) return true
    const dot = base.lastIndexOf('.')
    const stem = dot <= 0 ? base : base.slice(0, dot)
    if (stem.length >= 2 && new RegExp(`(^|[^a-z0-9_])${stem.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}([^a-z0-9_]|$)`, 'u').test(lower)) return true
  }
  return false
}

// ---- the carried test folders (R3-4 of pass 5) -------------------------------------------------------

/** Folder names whose files are test code or test data: tests, fixtures, snapshots, expected outputs, mocks. */
export const TEST_FOLDER = /^(?:tests?|__tests__|specs?|__snapshots__|snapshots|fixtures|__fixtures__|testdata|test-data|test_data|__mocks__|mocks|golden|expected)$/iu
/** Folders the test runner writes itself (a new file there is the runner's, not a changed oracle). */
export const RUNNER_OUTPUT_FOLDER = /^(?:__snapshots__|snapshots)$/iu
const NOT_CARRIED = /(?:^|\/)(?:node_modules|\.git|\.cortex|__pycache__|\.venv|venv|dist|build|coverage)\//u
/** Carried test files hashed per campaign. */
export const MAX_TEST_FILES = 5_000

/** Is this workspace-relative path under a test folder (dependency, cache and output folders aside)? */
export function inTestFolder(rel: string): boolean {
  const path = rel.replace(/\\/gu, '/').replace(/^\.\//u, '')
  if (NOT_CARRIED.test(path)) return false
  const parts = path.split('/')
  return parts.slice(0, -1).some(part => TEST_FOLDER.test(part))
}

/** Is this path under a folder the test runner writes itself (snapshots)? */
export function inRunnerOutput(rel: string): boolean {
  return rel.replace(/\\/gu, '/').split('/').slice(0, -1).some(part => RUNNER_OUTPUT_FOLDER.test(part))
}

// ---- the test runner configuration (R2-4 of pass 5) ---------------------------------------------------

/**
 * Test runner configuration files: changing one changes what the carried suite runs, so they are
 * part of the oracle of a test-suite campaign (hashed at the design approval, guarded while the
 * campaign runs). Matched on the file name, anywhere outside dependency and output folders.
 */
export const RUNNER_CONFIG = /(?:^|\/)(?:package\.json|(?:jest|vitest|ava|karma|playwright|cypress)\.config\.[cm]?[jt]s(?:on)?|\.mocharc(?:\.[a-z]+)?|\.c8rc(?:\.json)?|\.nycrc(?:\.json)?|conftest\.py|pytest\.ini|setup\.cfg|tox\.ini|pyproject\.toml|Cargo\.toml|go\.mod|tsconfig(?:\.[\w.-]+)?\.json|\.babelrc(?:\.json)?|babel\.config\.[cm]?js(?:on)?)$/u

/** Keys of `package.json` that decide what the test command runs (the rest may change freely). */
export const PACKAGE_TEST_KEYS = ['scripts', 'jest', 'mocha', 'ava', 'c8', 'nyc', 'vitest', 'type', 'imports', 'exports', 'main', 'workspaces'] as const

/** The runner configuration files among the workspace paths (dependency, cache and campaign folders aside). */
export function runnerConfigFiles(paths: readonly string[]): string[] {
  return paths
    .map(p => p.replace(/\\/gu, '/'))
    .filter(p => !/(?:^|\/)(?:node_modules|\.git|target|__pycache__|\.venv|venv)\//u.test(p) && !p.startsWith('.cortex/') && RUNNER_CONFIG.test(p))
    .sort()
    .slice(0, 200)
}

/** The hash of a runner configuration file: for `package.json` its test-relevant keys only. */
export function runnerConfigHash(rel: string, text: string | null): string {
  if (text === null || !/(?:^|\/)package\.json$/u.test(rel)) return textHash(text)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { return textHash(text) }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return textHash(text)
  const picked: Record<string, unknown> = {}
  for (const key of PACKAGE_TEST_KEYS) if (key in parsed) picked[key] = (parsed as Record<string, unknown>)[key]
  return sha256(JSON.stringify(picked))
}
